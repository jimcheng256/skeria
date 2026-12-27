# Client protocol

How a program follows and controls a running session. Version 1.

Connect to the Unix socket `NAME.sock`; [Files](usage.md#files) says where it is. Both sides send one JSON object per line, in UTF-8. Every object has `"v":1`. Ignore fields and message types that you do not know. A kernel can also ignore unfamiliar request fields. A successful answer alone does not establish support for an extra option. For example, an unrecognized delivery option on an otherwise valid `message` still leaves the text in history.

Try it from a shell:

```sh
(echo '{"v":1,"id":"1","op":"subscribe","after":0}'; sleep 5) |
  nc -U ~/.local/state/skeria/run/demo.sock
```

[`examples/room-observer.ts`](../examples/room-observer.ts) is a complete client that remembers its place.

## Requests

A request needs an `id`, a string of up to 128 characters that comes back in the answer. A request can be up to 132 KiB long, including the JSON envelope.

| `op`               | Fields                                                                                                            | Answer                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `status`           |                                                                                                                   | `status`                                                  |
| `identify`         | `name`                                                                                                            | `identified`, with `client`                               |
| `sessions`         |                                                                                                                   | `sessions`: every saved session                           |
| `subscribe`        | `after`, `last`, `session`, `kinds`, `topics`, `ephemeral`, `inputDrafts`, `commands`, `activities`, all optional | `subscribed`, then events                                 |
| `unsubscribe`      |                                                                                                                   | `unsubscribed`. No events follow it                       |
| `advertise-topics` | `topics`                                                                                                          | `topics-advertised`, with the client number when assigned |
| `get-event`        | `seq`                                                                                                             | `event-result`, one history item                          |
| `history`          | `before`, optional `limit`, `kinds`, `topics`                                                                     | `history`, one page of older events                       |

To identify or rename your connection, send `identify` with a name of 1 to 64 Unicode code points. Unicode control characters and unpaired surrogates are invalid. Names are display labels and may be shared by several clients. Repeating the current name returns `identified` without adding an event. The reply's `client` is the connection's number. See [Client numbers](#client-numbers).

- **`after`** is the number of the last event you have handled. Use 0 for everything. Without it, you get only what is new.
- **`last`** begins that many events back instead, counting only events eligible under the filters and recipient rules. It works only for the running session.
- **`session`** is the ID of an earlier session. Without it, you get the running one.
- **`kinds`** is a list of the event kinds you want, such as `["line"]`.

A client can have one subscription at a time.

### Loading older history

`history` reads the running session. It works while a subscription is active and requires no command grant. Request a page strictly before a sequence number:

```jsonl
{"v":1,"id":"older","op":"history","before":4210,"limit":200,"kinds":["line"]}
{"v":1,"id":"older","type":"history","session":"01a28d88-…","before":4210,"nextBefore":2210,"items":[]}
```

- `before` must be a safe integer from 1 through the newest sequence number plus one. `limit` defaults to 200 and accepts 1–500 items. `kinds` works as it does for `subscribe`.
- The reply covers sequences from `nextBefore` (included) to `before` (excluded). It returns items in ascending order. Each item is an `event` object with an `event` field, or a `gap` with `from`, `to` and `reason`. These items have no protocol envelope of their own. Gaps ignore the kind and topic filters and are clipped to the covered range.
- The kernel looks back at most 2,000 sequence positions and targets a reply of at most 256 KiB, including the newline. It can send a single larger item so a large event is still readable. The page may contain fewer items than requested, including zero.
- Pass `nextBefore` as `before` on the next request. A value of 1 means the start of history. Each connection may have one page request pending, including its reply. Other protocol messages can arrive while a page is pending, so match the reply by `id`.

### Filtering by topic

Set `topics` on `subscribe` or `history` to a list of 1–32 prefixes. Each prefix follows the same text rules as a message or annotation topic. A prefix matches its exact topic and any dot-separated descendant, case-sensitively. For example, `"map"` matches `map`, `map.room` and `map.room.isDark`. It skips `mapper` and `Map.room`. Any matching prefix is enough.

`kinds` selects event kinds first. The topic filter then narrows messages and annotations. Other selected kinds pass through, and subscriptions retain their existing recipient rules. Filtering applies to live delivery, catch-up, saved-session subscriptions, and history pages.

Omit `topics` to **accept all topics** on either request. An empty list is invalid, and `"*"` has no special meaning. This example subscribes to all messages and annotations regardless of topic:

```jsonl
{
  "v": 1,
  "id": "all",
  "op": "subscribe",
  "kinds": [
    "message",
    "annotation"
  ]
}
```

### Advertising topic hints

Send `advertise-topics` with a `topics` object whose optional `message` and `annotation` lists contain up to 32 prefixes in total. These lists use the same prefix rules. The declaration replaces all previous hints for the connection. An empty object or lists with no entries withdraw the hints. Other clients can see nonempty hints on that connection's `topics` field in `status.connected`. Disconnecting removes the declaration.

```jsonl
{"v":1,"id":"hints","op":"advertise-topics","topics":{"message":["mapper.status"],"annotation":["map"]}}
{"v":1,"id":"hints","type":"topics-advertised","client":4}
```

Advertisements are optional. Any client may publish undeclared topics. A nonempty declaration assigns a client number if needed. A withdrawal on a connection without a number leaves it unnumbered and omits `client` from the acknowledgement. Advertisements need no command grant and create no journal events.

### Fetching one event

Send `get-event` with the `seq` of an entry in the running session. The `event-result` reply carries the original entry as an `item` of type `event`. If that position is in a gap, the item has type `gap`, with `from` and `to` both equal to the requested sequence. `seq` must be a positive safe integer. A valid number past the newest event returns `bad-position`.

```jsonl
{"v":1,"id":"target","op":"get-event","seq":42}
{"v":1,"id":"target","type":"event-result","item":{"type":"gap","from":42,"to":42,"reason":"not-recorded"}}
```

Use the reply `id` to match concurrent subscription messages. Both `get-event` and `history` use the connection's one pending history read. The lookup uses the visibility of an explicit history request, including for directed messages. It needs no grant or client number and adds no event to the journal.

### Sending commands

| `op`         | Fields                                        | Answer                                                                             |
| ------------ | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| `acquire`    | optional `takeover`, `expectedGrant`, `lease` | `acquired`, with a `grant`, the connection's `generation` and your `client` number |
| `renew`      | `grant`, `nonce`                              | `renewed` with the grant                                                           |
| `release`    | `grant`                                       | `released`                                                                         |
| `send`       | `grant`, `text`, optional `causedBy`          | `accepted`, then `settled`                                                         |
| `message`    | `to`, `topic`, `ephemeral: true`, `data`      | `queued` without a sequence number                                                 |
| `message`    | `to`, `topic`, `text`, optional `replyTo`     | `posted`, with the message's `seq`                                                 |
| `gmcp`       | `grant`, `package`, `data`, optional          | `accepted`, then `settled`                                                         |
| `commit`     | `generation`, `revision`                      | `committed`, with the `seq` of the line                                            |
| `disconnect` | `generation`                                  | `disconnecting`                                                                    |
| `resize`     | `columns` and `rows`, or neither              | `resized`, with `applied`                                                          |

- **Control.** Only one client at a time can send. `acquire` fails with `control-held` if another client has control, unless `takeover` is true. You lose control when another client takes it, when you disconnect, and when the connection to the game ends. In the first and last case you get `revoked`, with the `grant` and a `reason` of `takeover` or `connection-ended`. On takeover, `by` gives the new holder as `{number, name?}`, and `seq` is the number of the `control` event. The end of a connection has no such event, so `seq` is missing then.
- **Sending.** `text` is one command without a line break, up to 4 KiB with the line ending that is added. `accepted` gives the `seq` of its `input` event. `settled` has an `outcome`:
  - `written`: it was handed to the system. The game may still not have received it.
  - `discarded`: it was not sent.
  - `uncertain`: the connection ended while it was being sent.
- **Posting a client message.** Set `to` to a connected client number from `status.connected` or to `"broadcast"`. A subscription to the running session receives messages addressed to its client number and broadcasts from other clients, including during catch-up, if it includes the `message` kind. A broadcast is skipped for its sender. `last` counts only the events eligible for that subscription. Posting needs no grant and sends nothing to the game. `posted` acknowledges the journal event, independent of whether any recipient is subscribed.
- **Message fields.** `topic` has 1–64 Unicode code points and `text` has 1–4096. Both are single-line strings without control characters or unpaired surrogates. A reply can supply the earlier message's `seq` as `replyTo`, scoped to the current session. The kernel checks that the sequence is in range. The client chooses the recipient and the message it is replying to.
- **Reading past messages.** Direct messages and broadcasts are recorded in session order. Explicit `history` requests and replay of saved sessions can read them regardless of the original recipients.
- **What caused it.** `causedBy` is the `seq` of the event that led directly to this command, such as your `activity` or an update of it. The `input` event keeps it, so that others can see why a command was sent. The kernel only checks that it is not in the future.
- **Borrowing control.** When the kernel advertises `hello.capabilities.expectedGrant === true`, the provider can use the `callerGrant` from a live call to borrow control. Start the activity with `causedBy` set to the call number before replying. Release control before ending the activity so `ske play` can take control back. Stop on revocation. See [conditional takeover](#conditional-takeover) and [the walking example](../examples/drive-client.ts).
- **Sending GMCP.** `package` is a name such as `Core.Supports.Set`, and `data` is a string that usually holds JSON. They are sent as they are. The rules are those of `send`, and `settled` means the same. It fails with `gmcp-off` if the game has not turned on GMCP.
- **Committing a prompt.** If you recognize a `tail` as a prompt that the game does not mark, `commit` turns it into a line. Name the tail's `generation` and `revision`. If the line has changed since, you get `stale-tail`. This does not need control.
- **Disconnecting.** `disconnect` ends the connection you name, and the session with it. It does not need control. You get a `connection` event, then `bye`.
- **Lending your window size.** If the session follows the client in control (`status.window.follow`), `resize` with `columns` and `rows` asks for the game to be told your size, and `resize` without them withdraws it. Each is a whole number from 1 to 65535, and a size smaller than 40 columns or 10 rows is raised to that. Any client may send it, at any time, without a grant: the kernel keeps your latest, and uses it while you have control. A change is sent once the size has been still for 300 ms. If you gain control with a size lent, it is sent at once. When you lose control, withdraw your size or disconnect, the session's preset size applies again. `applied` is true if your size is in effect or about to be, and false if the session's size is fixed or another client has control. A client that does not show the game's lines as they arrive, such as a script, should not lend a size.

### Conditional takeover

When the kernel accepts a call from the controller, it includes that grant number in the live notification to the provider. It omits the field if the caller lacks control. The call event in the journal is unchanged. Here the caller is client 3 and currently holds grant 10.

```jsonl
{"v":1,"type":"call","call":42,"client":{"number":3},"callerGrant":10,"command":"walk","arguments":{"commands":"north"}}
{"v":1,"id":"borrow","op":"acquire","takeover":true,"expectedGrant":10}
{"v":1,"id":"borrow","type":"acquired","grant":11,"generation":1,"client":4}
```

Require the advertised capability on this connection and a positive safe integer `callerGrant` before attempting automatic borrowing. Never carry a grant across sessions. Older kernels can ignore an unfamiliar field and execute an unconditional takeover. Do not probe them or retry a failed borrow without its condition.

`expectedGrant` requires `takeover: true`. The kernel compares it with the current grant in the same operation that transfers control. A vacant controller or any different grant, including one reissued to the same client, gives `grant-changed` while connected. A failed comparison leaves the holder, queued commands and journal intact. A matching requester already in control gets its existing grant. Ordinary acquisition and explicit unconditional takeover retain their behavior.

The comparison checks continuity of control only. Calls can still be cancelled. Release a late grant after cancellation. Wait for acknowledgement of the reply before starting automatic input, and handle a rejected reply by releasing the grant and ending the activity.

### Renewable control loans

Check both `hello.capabilities.controlLease === true` and `expectedGrant === true` on this socket before sending a leased acquisition. An older kernel can ignore the opt-in. Require a live caller grant. Add `lease: true` to conditional takeover and require the same flag on `acquired`. A lease requires a transfer to a different holder. Never retry with a weaker request. Unleased acquisitions keep their behavior.

Two seconds after acquisition or successful renewal the holder receives one `challenge` with positive integer `grant` and `nonce`. In the ordinary receive loop, reply once with `renew` and both values. Only the matching holder and outstanding challenge can extend this grant. A stale renewal returns `not-in-control`. Neither message enters history.

```jsonl
{"v":1,"type":"challenge","grant":11,"nonce":3}
{"v":1,"id":"beat","op":"renew","grant":11,"nonce":3}
{"v":1,"type":"renewed","id":"beat","grant":11}
```

At ten seconds from acquisition or the last valid response, the grant expires even if delivery stalls. Deadline checks include elapsed wall time when the kernel resumes. Expiry records one `control` event with state `released` and reason `lease-expired`, and sends the holder `revoked` with that reason and the `seq` of the event. Expiry, takeover and departure of a leased holder discard waiting commands. An upstream write already started can finish. Voluntary release preserves accepted input. Release before ending the related activity. A grant change does not cancel calls or end activities. An expired borrower must stop, clean up its work and require a fresh invocation.

### Sending a disposable view

Use this for a replaceable snapshot. Losing it must never change a decision, issue a command or discard the only copy of a state change. Keep authoritative state at the publisher. Refresh after reconnect or a missed update. Use recorded messages for information that must survive.

Check `hello.capabilities.directedEphemeral` on both connections first. Require valid positive integer limits. If absent or malformed, disable this path. Never probe with recorded text. The recipient subscribes to the running session with `ephemeral: true`, waits for `live` and can then tell the publisher it is ready. The subscription also receives ordinary events. Its kinds must include messages if specified. The usual topic prefix rules apply.

```jsonl
{"v":1,"id":"watch","op":"subscribe","kinds":["message"],"topics":["view"],"ephemeral":true}
{"v":1,"id":"f1","op":"message","to":3,"topic":"view.grid","ephemeral":true,"data":{"revision":7}}
{"v":1,"id":"f1","type":"queued"}
{"v":1,"type":"ephemeral","client":{"number":7},"to":3,"topic":"view.grid","data":{"revision":7}}
```

Here #3 subscribes and #7 sends. Supply a connected client number and any JSON value up to `maximumDataBytes` (131072 serialized UTF-8 bytes). Omit `text` and `replyTo`. Omit the flag entirely for normal operations. Structured `data` on a recorded message is invalid. No sequence number, journal event, history item or replay results from a disposable update.

`queued` means the kernel accepted the write. The two sockets may see their messages in either order. Delivery can fail after acceptance. A subscription ends with unsubscribe or disconnect. Pending writes precede the unsubscribe acknowledgement. Reconnecting gives a new participant number.

Encoded notifications including LF count through write completion against `maximumPendingBytes` (4194304 per recipient) and `maximumTotalPendingBytes` (16777216 across the kernel). Each recipient can have at most 256 pending disposable writes. On `backlog`, slow down and retry only the latest view. On `not-ready`, check the subscription and wait for readiness. On `unknown-client`, rediscover the recipient.

#### Broadcasting a disposable view

For shared snapshots, also require `hello.capabilities.ephemeralBroadcast === true`. Use the same subscription and limits. Send one request with `to: "broadcast"`. The kernel excludes the sender and checks the topic and kind filters of each live, opted-in subscriber. A subscriber still catching up does not participate. The kernel treats payloads as opaque JSON. The application defines topics, data fields, revisions and recovery.

```jsonl
{"v":1,"id":"b1","op":"message","to":"broadcast","topic":"view.summary","ephemeral":true,"data":{"revision":8}}
{"v":1,"id":"b1","type":"queued","accepted":2,"skipped":1}
{"v":1,"type":"ephemeral","client":{"number":7},"to":"broadcast","topic":"view.summary","data":{"revision":8}}
```

Only broadcast replies include counts. `accepted` counts matching recipients whose writes were admitted. `skipped` counts matching recipients whose writes exceeded a budget. Both are zero when nobody matches. Each accepted copy is charged in full. A slow subscriber can miss a snapshot while other readers receive it. The kernel rotates the starting recipient for successive broadcasts by a sender. It keeps no snapshot for late readers. Never retry an entire broadcast based on these counts. Publish the next fresh snapshot or arrange a directed refresh. Recorded broadcasts keep their existing journal semantics.

### Annotating the journal

Send `annotate` with `target` (a positive event sequence in the running session), `topic` (as for `message`), and `data` (a JSON value of at most 8192 serialized UTF-8 bytes). A grant is unnecessary. `annotated` returns the new event's `seq`. The event has kind `annotation`, the author's `client`, and the three request fields. It can be read through subscriptions, history, and replay. A missing target or one in a gap returns `unknown-target`. The original event stays intact.

### Sharing input drafts

On a subscription to the running session, set `inputDrafts` to `"watch"` to receive drafts or `"edit"` to also publish drafts and receive suggestions. The active mode is shown in `status.connected[].inputDrafts`. These messages travel after `live`, independently of `kinds`, and have no journal sequence. Reconnection makes a new client number.

- **`input-draft` request.** Send `revision` (a strictly increasing positive integer for this client), `text` (a string or `null`), and optionally `appliedSuggestion` with the token of an accepted suggestion. `draft-shared` echoes the revision. Other draft subscribers receive an `input-draft` message with that content and the publisher's `client` origin. `null` withdraws a draft, while an empty string shares an empty input. New watchers get the latest visible drafts, and slow watchers may skip intermediate snapshots. On withdrawal by the kernel, the clear can repeat the last revision. Hidden input and editor departure withdraw visible drafts.
- **`suggest-input` request.** Send `to` (a connected editor's client number), `text`, and optionally `baseRevision`. `suggestion-forwarded` contains an opaque `suggestion` token for the queued delivery. The editor receives `input-suggestion` with the token, its sender's `client`, the proposed `text`, and any `baseRevision`. The editor decides whether to offer or accept it. Only a subsequent draft snapshot carrying the token reports that the editor applied it.
- Draft and suggestion text accepts empty text and has a limit of 4094 UTF-8 bytes without control characters, unpaired surrogates or line separators. A stale draft revision returns `stale-draft`. An unsuitable editor returns `not-an-editor`, and a full suggestion queue returns `backlog`. While Telnet ECHO hides input, visible draft publication and suggestions return `input-hidden`. Neither operation sends to the game or requires a grant.

### Offering and calling commands

A client can offer commands for the other clients to call. A mapper could offer `route`, for example, and a player's client could list it and call it. The kernel passes calls on and gives the commands no meaning. Nothing here is sent to the game, and no request needs a grant.

| `op`             | Fields                                                              | Answer                                            |
| ---------------- | ------------------------------------------------------------------- | ------------------------------------------------- |
| `offer-commands` | `commands`                                                          | `commands-offered`, with the client number if any |
| `call`           | `to`, `command`, `arguments` and `timeoutMs`, the last two optional | `called`, with the number of the `call`           |
| `cancel`         | `call`                                                              | `call-updated`                                    |
| `progress`       | `call`, `text`                                                      | `call-updated`                                    |
| `reply`          | `call`, `outcome`, `text`, optional `data`                          | `call-updated`                                    |

```jsonl
{"v":1,"id":"o","op":"offer-commands","commands":[{"name":"route","description":"Show the way to a place","parameters":[{"name":"place","type":"string","required":true,"rest":true}]}]}
{"v":1,"id":"o","type":"commands-offered","client":4}
```

- **Offering.** Each list replaces the client's last one, and an empty list withdraws it, as does leaving. There can be 32 commands in 16 KiB. A command has:
  - `name`: a lowercase letter and then up to 31 lowercase letters, digits and hyphens.
  - `description`: one line of up to 200 characters.
  - `parameters`, optional: up to 16, in the order in which a user types them. Each has a `name` like a command's and a `type`, which is `"string"`, `"number"`, `"boolean"` or a list of the only strings allowed. It can have a `description`, and be `required`, take the `rest` of a line, spaces included, or say that the client `completes` it, as explained below. Required ones come first, and only the last one, a string, can take the rest.
  - `mode`, optional: `"quick"`, the default, or `"task"`, for something that goes on until it is finished or cancelled.
- **Finding commands.** On a subscription to the running session, set `commands` to `true`. After `live`, and at every change, you get a `commands` message with all that is offered now. It has `clients`, a list of `client` and `commands`. `status.connected[].commands` has only the names.
- **Calling.** Name the client and one of its commands. `arguments` is a JSON object by the names of the parameters, of up to 8 KiB. The kernel does not compare it with what was offered, so the provider has to. A client can have 16 calls open. A quick command is given 30 seconds and a task has no limit, unless `timeoutMs` says otherwise, up to 10 minutes.
- **Being called.** The provider gets a `call` message with the number of the `call`, the `client` that called, the `command` and the `arguments`. It comes whether or not the provider has a subscription. Send `reply` once, with an `outcome` of `done` or `failed` and a `text` for people, which can have line breaks. `data` can have any JSON for programs. Both together can have 8 KiB. `progress` can come before it, any number of times. A slow caller may get only the latest.
- **The end of a call.** The caller always gets one `call-ended`, with an `outcome`: `done` or `failed` from the provider, `cancelled`, `timed-out`, or `provider-left`. If the caller cancels or leaves, or time runs out, the provider gets `call-stopped` with a `reason` of `cancelled` or `timed-out`. A call is never repeated or given to another client.
- **Completing arguments.** While someone types an argument for a parameter that `completes`, a client can send `complete` with `to`, `command`, `parameter` and the `text` so far. The provider gets a `complete` message with these and the number of the `completion`. It sends `offer-completions` with that number and `items`, a list of up to 20, each with a `value`, the whole argument, and an optional `description`. The one who asked gets `completions` with the `items`. A successful offer returns `completions-offered` to the provider. The list is empty if there was no answer within 300 milliseconds, the provider left, or the same client asked again, since each has only its latest question open. An answer that comes later gets the error `unknown-completion`, which does no harm. Nothing of this is recorded.
- **In the history.** Events of the kinds `call` and `call-ended` record both, with the client that caused each. The number of a call is the `seq` of its `call` event. Offers and progress are not recorded. **Act only on `call` messages, never on `call` events,** which are also read again in replays.

[`examples/command-client.ts`](../examples/command-client.ts) can offer commands and call them.

### Showing what you do

A client that does something over time can show it to the others as an activity. A mapper could show how far the player is on a route, for example, and a script what it is doing and why it stopped. The kernel gives activities no meaning, sends nothing to the game for them, and asks for no grant.

| `op`              | Fields                                                                     | Answer                                                |
| ----------------- | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `start-activity`  | `type`, `status`, optional `causedBy`                                      | `activity-started`, with the number of the `activity` |
| `update-activity` | `activity`, `status`                                                       | `activity-updated`                                    |
| `end-activity`    | `activity`, `outcome`, optional `causedBy`, `summary`, `reason` and `data` | `activity-updated`                                    |
| `stop-activity`   | `activity`, optional `reason`                                              | `activity-updated`                                    |

```jsonl
{"v":1,"id":"a","op":"start-activity","type":"route","status":{"title":"Route to the mill","state":"running","progress":{"done":0,"total":37,"unit":"steps"},"fields":[{"label":"From","value":"the plains"}],"text":"Next: go north"}}
{"v":1,"id":"a","type":"activity-started","activity":4711}
{"v":1,"id":"e","op":"end-activity","activity":4711,"outcome":"stopped","causedBy":4790,"summary":"stopped after 12 steps","reason":"the door north is locked","data":{"code":"door-locked"}}
```

- **The `type`** says what sort of thing it is, in the form of a command's name.
- **The `status`** says what people should know. It has meaning and no layout: whoever shows it decides how. It can have 4 KiB, and each text in it is one line of up to 200 characters.
  - `title`: the only part that is required.
  - `state`: `running`, the default. `waiting` is for the game, or for something that the player has to do. `paused` means that it goes on only when the player says so. `attention` means that something is wrong. `ske play` has [a color for each](usage.md#what-clients-are-doing).
  - `progress`: `done`, with an optional `total` and `unit`.
  - `fields`: up to 6, each with a `label` and a `value`, the most important first.
  - `text`: what happens now.
- **An update** replaces the whole `status`. Each is recorded, so send one when something has changed that people would want to know, and gather what changes quickly. More than 10 in a second for one activity get the error `too-many-updates`. Then send the latest a little later.
- **The end** comes once, with an `outcome` of `done`, `failed` or `stopped`. The `summary` is what is left to say of it, such as `arrived after 37 steps`, and the `reason` explains it. Each is one line. For programs, `causedBy` is the `seq` of the event that led directly to the end, and `data` is any JSON value of up to 4 KiB, such as `{"code":"door-locked"}`. The kernel gives it no meaning, so say in your own documents what yours means. If the owner leaves, the kernel ends its activities with the outcome `client-left` and none of these four.
- **Stopping** is a request that any client can make. The owner gets `activity-stop` with the `client` that asked, its `reason`, and the `seq` of the event, which can be the `causedBy` of the end, whether or not it has a subscription. It hears only of the first request. It stops in its own way, can go on until it is safe to stop, and ends the activity itself. So a request is no guarantee. To keep a client from sending commands, take control.
- **`causedBy`** of a start is the `seq` of the event that led directly to the activity, such as a `call`. For it and that of the end, the kernel only checks that it is not in the future.
- **Watching.** On a subscription to the running session, set `activities` to `true`. After `live` you get one `activities` message with all that are running then: their `activity`, `client`, `type`, `status`, `causedBy` if there is one, and `stopping` if someone has asked for that. What happens to activities from then on comes as events, whatever `kinds` you chose. `last` does not count them, and earlier ones are not replayed, unless you ask for their `kinds`, too.
- **In the history.** The kinds are `activity`, `activity-updated`, `activity-stop` and `activity-ended`. The number of an activity is the `seq` of its first event and unique in the session. The last event has the `title`, so that it can be read alone. **Act only on `activity-stop` messages, never on the events,** which are also read again in replays.
- **Limits.** A client can have 4 running at once.

[`examples/activity-client.ts`](../examples/activity-client.ts) can show an activity, watch those of others and ask them to stop.

### Errors

| `code`                                    | Cause                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| `bad-request`, `unsupported-version`      | The request is wrong. Do not repeat it                                                     |
| `unknown-session`, `bad-position`         | No such session, or `after`, `before`, `replyTo`, `seq` or `causedBy` is outside its range |
| `unknown-target`                          | The event to annotate is unavailable or in a gap                                           |
| `input-hidden`                            | The game has hidden input, so visible drafts and suggestions are unavailable               |
| `not-an-editor`                           | Publishing a draft or receiving a suggestion requires an editor subscription               |
| `stale-draft`                             | The draft revision did not advance                                                         |
| `unknown-command`, `unknown-call`         | The client offers no such command, or the call is not open or not yours                    |
| `unknown-completion`                      | The answer to `complete` came too late, or was not yours to give                           |
| `too-many-calls`                          | You have 16 calls open                                                                     |
| `unknown-activity`                        | The activity is not running, or not yours to change                                        |
| `too-many-activities`, `too-many-updates` | You have 4 activities running, or have updated one 10 times in a second                    |
| `not-ready`                               | Recipient lacks a matching live subscription for disposable messages                       |
| `unknown-client`                          | The addressed client number is absent from the connected roster                            |
| `already-subscribed`, `not-subscribed`    | See `subscribe`                                                                            |
| `history-busy`                            | A history page or exact lookup is already pending on this connection                       |
| `grant-changed`                           | The expected grant is no longer current, including when control is vacant                  |
| `control-held`, `not-in-control`          | Another client has control, or your `grant` has ended                                      |
| `not-connected`                           | There is no connection to the game                                                         |
| `backlog`                                 | A command, suggestion or disposable output queue is full                                   |
| `gmcp-off`                                | The game has not turned on GMCP                                                            |
| `stale-tail`                              | The unfinished line has changed                                                            |
| `storage-failed`                          | The history could not be read                                                              |
| `too-many-clients`                        | 32 clients are connected already                                                           |

## Messages

| `type`      | Meaning                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`     | Sent first, with the `session` ID, its `name` and the number of its `latest` event                                                    |
| `ephemeral` | Disposable directed or broadcast data, only on opted-in live subscriptions                                                            |
| `event`     | One `event`. `replay` is true if it happened before you subscribed                                                                    |
| `gap`       | Events `from` to `to` cannot be returned. `reason` is `not-recorded`, `damaged` or `truncated`                                        |
| `live`      | The replay is complete. What follows is new                                                                                           |
| `tail`      | The unfinished line at the end of the output. See [below](#the-unfinished-line)                                                       |
| `recording` | Whether history is being saved: `state` is `recording` or `degraded`, and `lost` counts lost events                                   |
| `end`       | An earlier session has been sent to its end. You can subscribe again                                                                  |
| `error`     | A request failed, with a `code` and a `message`                                                                                       |
| `bye`       | The session has ended, because its connection did or someone stopped it. If the last events could not be saved, `unsaved` counts them |

```jsonl
{"v":1,"type":"subscribed","id":"1","session":"01a28d88-…","through":2}
{"v":1,"type":"event","replay":true,"event":{"v":1,"session":"01a28d88-…","seq":2,"time":"2026-12-19T09:00:50.301Z","generation":1,"kind":"line","ending":"newline","text":"North Road"}}
{"v":1,"type":"live"}
{"v":1,"type":"tail","tail":{"session":"01a28d88-…","generation":1,"revision":7,"time":"2026-12-19T09:00:51.020Z","text":"Name: "}}
```

### Discovering capabilities

The first message on each socket may include `capabilities`. These examples show an older kernel and a current one, each greeting a separate connection.

```jsonl
{"v":1,"type":"hello","session":"example","name":"demo","latest":1}
{"v":1,"type":"hello","session":"example","name":"demo","latest":1,"capabilities":{"maximumRequestBytes":135168,"directedEphemeral":{"maximumDataBytes":131072,"maximumPendingBytes":4194304,"maximumTotalPendingBytes":16777216},"ephemeralBroadcast":true,"expectedGrant":true}}
```

`maximumRequestBytes` is a positive integer counting UTF-8 bytes in the entire JSON request, excluding the final LF. Individual operations may have lower limits. Older v1 kernels omit the object and accept up to 64 KiB per request.

Read the greeting again on every connection, even when rejoining the same session. Ignore unknown fields. If capabilities are absent or malformed, use v1 defaults. Require explicit, valid support for each optional action. A version number or a successful trial request cannot establish support because older kernels may ignore unfamiliar request fields.

### Client numbers

A connection gets a number when it first takes part in the session: with `identify`, `subscribe`, `acquire`, `commit`, `resize`, `disconnect`, a successful `message` or `annotate`, a nonempty `advertise-topics` or `offer-commands`, a `call` that can be made, a `start-activity` or `stop-activity` that succeeds, or an attempt to `suggest-input` while input is visible. A refused conditional acquisition allocates no number. A connection that only asks for `status`, `sessions`, `history` or `get-event` never gets one, and is not listed among the session's clients. Numbers start at 1, stay fixed for the life of the socket, and are never reused in a kernel run. Opening a new socket means taking part again, with a new number. `identified` and `acquired` say which number you have.

### Status

The `status` in a `status` message has these fields:

| Field                               | Meaning                                                                                                                                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session`, `name`, `started`, `pid` | The session's ID, its name, when it started and its process                                                                                                                                   |
| `host`, `port`                      | The game's address                                                                                                                                                                            |
| `connection`                        | Its `name`: `idle`, `connecting`, `connected`, `closing` or `closed`, the last with a `cause`                                                                                                 |
| `generation`                        | The number of the connection, from 1                                                                                                                                                          |
| `controlled`                        | Whether any client has control                                                                                                                                                                |
| `serverEchoes`                      | Whether the game has turned off echo, as for a password. See [Hidden input](#hidden-input)                                                                                                    |
| `window`                            | The size the game is told, or will be if it asks: `columns` and `rows`. Also `follow`, whether the client in control may lend its size, and the preset size, `presetColumns` and `presetRows` |
| `latest`, `written`                 | The number of the newest event, and of the newest one that is saved                                                                                                                           |
| `recording`                         | As in a `recording` message                                                                                                                                                                   |
| `clients`                           | How many clients take part. A connection that has only asked questions is not counted                                                                                                         |

`connected` lists every current client that takes part, in the order of their numbers, including the requester if it does. Each entry has `number`, optional `name`, and `controlling`.

### The unfinished line

A `tail` holds all of the unfinished line so far, with `spans` and `controls` like a `line` event. Each one replaces the one before. The next `line` event with the same `generation` ends it, and no empty `tail` follows. If you choose `kinds`, you get a `tail` only if `line` is among them.

### Hidden input

While the game has turned off echo, do not show what the user types. To know when:

1. Subscribe, with `option` among your `kinds` if you choose them. Then ask for `status`, and begin with its `serverEchoes`.
2. After that, follow the `option` events that are not a `replay`, with `side` `remote` and `option` 1. Input is hidden while `enabled` is true.

## Events

`session` and `seq` identify an event for good. `seq` counts up from 1 without skipping and alone decides the order. `generation` counts connections to the game.

| `kind`         | Fields                                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line`         | `text` and `ending`, with `spans` and `controls` if it has any                                                                                                                                                                         |
| `input`        | `text`, or `"omitted":"echo"` if the game had turned off echo. Also the `grant` and the ID of the `request` that sent it                                                                                                               |
| `control`      | `state`: `acquired` or `released`, with the `grant`. If `acquired`, `takeover` says whether another client lost control                                                                                                                |
| `message`      | `client` (sender), `to`, `topic`, `text` and optional `replyTo`                                                                                                                                                                        |
| `input-failed` | `input`, the `seq` of the command or GMCP message, and `outcome`: `discarded` or `uncertain`                                                                                                                                           |
| `connection`   | `state`: `open` or `closed`, with `host`, `port` and, when closed, a `cause`                                                                                                                                                           |
| `option`       | A Telnet option that changed: its number `option`, `enabled`, and `side`: `remote` for what the game does, `local` for what Skeria does                                                                                                |
| `charset`      | `charset`: `UTF-8` or `US-ASCII`, agreed with the game. After `US-ASCII`, commands with other characters are refused                                                                                                                   |
| `gmcp`         | A GMCP message: `direction` (`received` or `sent`), `package`, and `data` as text if there is any. If a client sent it, also the `grant` and `request`. `"omitted":"echo"` replaces the `data` sent while the game had turned off echo |
| `window`       | The game was told this window size: `columns`, `rows`, and `lent`, true if the client in control lent it and false for the session's preset                                                                                            |
| `diagnostic`   | `message`: something the game sent that Skeria could not use                                                                                                                                                                           |

A `client` event has a `state` of `identified` or `left`. The former records a first identification or a rename. The latter records a named client's departure, including when the kernel shuts down with the client still attached. Its origin always includes the name. Use `"kinds":["client"]` to request these events alone.

Client-caused events carry a `client` origin with `number` and, if the client had identified, its name at the time. This includes control changes, commands, client messages, annotations, client-sent GMCP, lent window sizes, committed prompts, requested closes, and client lifecycle events. Preset window sizes and events caused by the game or kernel omit the origin, as do entries from earlier recordings. Protocol and record versions remain 1.

A line's `ending` is `newline`, `ga` or `eor` for a marked prompt, `committed` if a client recognized a prompt, `closed` if the connection ended, or `limit` if it was too long and the next line continues it.

A line's `time` is when it began to arrive. It can be earlier than that of the events before it.

### GMCP

Skeria asks every game for GMCP. Once it is on, Skeria sends `Core.Hello` with its name and version, then `Core.Supports.Set` with the packages `Char 1` and `Room 1`, and nothing more by itself. To get others, send `Core.Supports.Add`. The choice applies to the whole session, not to one client.

Every message that arrives becomes an event, whether or not anyone asked for it. `data` has not been checked, so be ready for text that is not JSON. A message can arrive in the middle of a line, and then its event comes before the line's.

## Styles

`text` has no escape sequences. They are kept beside it, with positions counted in UTF-16 units, as in JavaScript strings.

- **`spans`** say how parts of the text look: `start`, `end` (not included) and `style`. A style has any of `bold`, `faint`, `italic`, `blink`, `inverse`, `hidden` and `strike`, all `true`, and `underline`, `foreground` and `background`. A color is a palette number from 0 to 255 or a string such as `"#ff8700"`.
- **`controls`** hold everything that was taken out of the text, exactly as it was sent: `at`, `sequence` and `meaning`. Insert each `sequence` before the character at its position, in order, to rebuild the original line.

| `meaning` | The sequence                                 |
| --------- | -------------------------------------------- |
| `style`   | Is fully described by the spans              |
| `unknown` | Was not understood, or only in part          |
| `broken`  | Never ended. Do not send it to a terminal    |
| `return`  | Is a carriage return at the edge of the line |

## Writing a reliable client

Use the [inspect and replay workflows](usage.md#find-data-for-an-external-client) to see which packages and line endings a saved session contains before choosing what your client subscribes to.

- Save the `session` and `seq` of the last event you handled. After a restart, subscribe with that `seq` as `after`. If `hello` shows another session, that one has ended, so read the rest of it with `session`.
- Read at your own pace. A slow or suspended client misses nothing and delays nobody.
- A complete session ends with a `connection` event whose `state` is `closed`. A saved one without it is still running, or its end was lost to a crash or a full disk.
- While catching up, do not act on events with `replay` true, or you will react to the past.
- Act on whole lines. Use a `tail` only to recognize a prompt that the game does not mark.
- Give every `send` a new `id` that no other client would use. If you lose the connection before the answer, do not send again. Read the events after your last `seq` and look for an `input` with your `request`. If it is there, the command was accepted.
