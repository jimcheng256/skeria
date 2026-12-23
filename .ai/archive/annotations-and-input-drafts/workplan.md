# Workplan for journal annotations and input drafts

Approved and completed 2026-12-22. Based on `ebd55fe`, and merged onto `main` by fast-forward. See the [client protocol](../../../docs/client-protocol.md) and [architecture](../../architecture.md).

## 1. Annotate an existing journal entry

Add an `annotate` request carrying the target entry's `seq`, a topic, and a bounded JSON value. The current session supplies the other half of the target ID. The kernel verifies the target exists in the running session's journal and returns an explicit error for an unavailable target, including a gap. No control grant is required.

Append a new `annotation` event with its own `seq`, the author's existing `client` origin, and the target and payload from the request. The original entry stays intact. Multiple annotations can refer to one target. Clients decide what to do with a topic and can handle an annotation whose target is outside their current page or subscription filter. Annotations are available through subscriptions, history, and replay.

### Draft wire shape

An observer labels journal entry 42. The acknowledgement returns the new annotation's sequence number, 47. Subscribers receive it in the existing `event` envelope.

```jsonl
{"v":1,"id":"a1","op":"annotate","target":42,"topic":"map.room","data":{"name":"Market Square"}}
{"v":1,"id":"a1","type":"annotated","seq":47}
{"v":1,"type":"event","replay":false,"event":{"v":1,"session":"01985f00-0000-7000-8000-000000000002","seq":47,"time":"2026-12-22T17:00:00.000Z","generation":1,"kind":"annotation","client":{"number":4,"name":"mapper"},"target":42,"topic":"map.room","data":{"name":"Market Square"}}}
```

`target` is a positive safe integer scoped to the event's `session`. An unavailable target returns `unknown-target`, including an entry in a journal gap. Reuse the message topic limit and start with a proposed 8 KiB limit on the serialized `data` value, measured in UTF-8 bytes. Any JSON value is allowed within the limit. The kernel supplies the event header and author.

Prototype a game-agnostic example using the practice session. Have one client annotate a line and a second client show the association live and after replay. Keep interpretation in the example client. Cover missing and gapped targets, multiple authors, history and replay order, and the absence of upstream writes. Review the protocol shape and example before committing this increment.

## 2. Share and suggest unsent input

Use two typed, live-only IPC operations. Drafts change frequently and describe what is in a particular client's editor right now. Keep them out of the journal and replay.

- **Share a draft.** A participating frontend publishes its current unsent text and a per-editor revision. Start with a 250 ms interval while the value is changing. Send only the latest changed value, and clear the advertised draft on submit, explicit clear, or disconnect. The kernel attributes snapshots to the publishing client and relays them to interested live clients. Retain at most the latest value per publisher for initial subscriptions and coalesce pending snapshots for slow readers. Empty text is valid.
- **Suggest a draft.** An external client addresses a suggestion to one frontend using its client number. Include replacement text, a correlation ID, and optionally the draft revision on which the suggestion was based. A transport acknowledgement confirms the kernel accepted the request. The frontend owns the decision to decline, ignore, or offer the suggestion for user acceptance. If accepted, it replaces the draft locally and may respond with a new draft snapshot that references the suggestion ID. A suggestion for an older revision must never silently overwrite newer typing.

Reuse the existing Telnet ECHO state. Frontends clear the advertised draft and suppress snapshots while the game hides input. The kernel stops forwarding draft text and clears cached values during that period as well. On leaving that state, sharing resumes with a fresh visible edit. Applying a suggestion only edits the local input box. Submission remains a separate user action under the usual command grant.

**Startup sharing.** At startup, the TUI reads `status.connected` before registering its own editor subscription. Enable draft publishing for that attachment if another client already advertises `inputDrafts: "watch"` or `inputDrafts: "edit"`. Both modes receive drafts. If there is no such client, the TUI still advertises its editor capability and can receive suggestions, but it shares no input drafts on that attachment. An observer that needs drafts should connect before the TUI. For a fresh attachment, check the roster again. An acceptance is observable through a correlated snapshot only when the editor is sharing drafts.

Start with the built-in TUI and an external demo client. The TUI owns an editable buffer and can present a suggestion without replacing what the user is typing. Plain play and bridged Telnet can participate later where they can observe and edit an actual frontend buffer. The protocol does not require every connected client to offer either capability.

**TUI acceptance.** Keep one pending suggestion. If it extends the draft and the cursor is at the end, preview the suffix inline in dim text. Otherwise show the proposed replacement separately and keep the current draft visible. Label the preview with Ctrl+Y as the accept shortcut. Ctrl+Y applies the suggestion to the editor only, and Enter still submits the actual draft. Drop the preview when a newer local edit makes it stale, even if the new revision has yet to be published. Hide the preview and disable acceptance while Telnet ECHO hides input. Preserve the input widget's existing Ctrl+Y behavior when there is no eligible suggestion. Leave Tab unchanged for the first version.

### Draft wire shapes

Add an optional `inputDrafts` field to `subscribe` for the running session. `"watch"` receives snapshots. `"edit"` receives snapshots and declares that the subscriber owns an input box that can receive suggestions. Omitting the field keeps ordinary subscription behavior. Send current snapshots after the `live` marker. Draft traffic uses its own message types and is independent of the journal `kinds` filter.

Expose the active subscription mode as `inputDrafts` on the corresponding entry in `status.connected`. Omit the field when the client has no active draft subscription. This lets watchers discover editors that accept suggestions and lets the TUI check whether another client watches drafts at startup. Example roster entries from a status reply:

```jsonl
{"number":4,"name":"draft demo","controlling":false,"inputDrafts":"watch"}
{"number":7,"name":"ske play","controlling":true,"inputDrafts":"edit"}
```

A frontend publishes its current input. The kernel acknowledges the revision and relays the snapshot to opted-in subscribers other than its publisher.

```jsonl
{"v":1,"id":"sub","op":"subscribe","inputDrafts":"edit"}
{"v":1,"id":"d8","op":"input-draft","revision":8,"text":"look"}
{"v":1,"id":"d8","type":"draft-shared","revision":8}
{"v":1,"type":"input-draft","client":{"number":7,"name":"ske play"},"revision":8,"text":"look"}
```

The frontend increases `revision` on each local edit or clear, scoped to its current client number. `text:null` withdraws the snapshot and `text:""` shares a visible empty editor. On disconnect or a transition into hidden input, the kernel can forward a withdrawal with the last accepted revision. A recipient treats that withdrawal as clearing the cached text at that revision. A later visible snapshot must have a higher revision. Draft and suggestion text are bounded single-line strings. The proposed initial limit is 4,094 UTF-8 bytes.

An observer suggests replacing client 7's revision 8 with `look north`. The kernel allocates an opaque, session-scoped suggestion token and directs the suggestion to the editor.

```jsonl
{"v":1,"id":"s1","op":"suggest-input","to":7,"baseRevision":8,"text":"look north"}
{"v":1,"id":"s1","type":"suggestion-forwarded","suggestion":"s12"}
{"v":1,"type":"input-suggestion","suggestion":"s12","client":{"number":4,"name":"mapper"},"baseRevision":8,"text":"look north"}
```

`baseRevision` is optional. When it is absent, the editor can use the revision at presentation time to detect typing before acceptance. `suggestion-forwarded` acknowledges routing to the active editor. The editor may decline or ignore the suggestion. An absent client or a connected client without an active editor subscription returns an error. Suggestions are live-only, including for a client that reconnects.

If the user accepts the suggestion, the editor can report what it actually put in the input box by publishing the next snapshot with `appliedSuggestion`. The suggester can watch for the token and verify the destination client's number. This confirms an edit to the draft. Only a subsequent user submission produces an `input` journal event.

```jsonl
{"v":1,"id":"d9","op":"input-draft","revision":9,"text":"look north","appliedSuggestion":"s12"}
{"v":1,"type":"input-draft","client":{"number":7,"name":"ske play"},"revision":9,"text":"look north","appliedSuggestion":"s12"}
```

### External demo client

Add `examples/input-draft-client.ts`, a Node TypeScript example in the style of the [messaging demo](../../../examples/message-client.ts). Run it as `node examples/input-draft-client.ts SOCKET NAME` alongside the TUI and the local practice game. It identifies itself and subscribes with `inputDrafts: "watch"`. After `live`, it prints each observed editor's client number, revision, text, and withdrawals.

- `suggest CLIENT TEXT` uses the most recent visible revision for that editor. `suggest-at CLIENT REVISION TEXT` uses an explicit revision so the walkthrough can reproduce a stale suggestion. Preserve spaces inside the proposed text.
- Display the routing acknowledgement and its token. If the target later publishes a snapshot with the matching `appliedSuggestion` token, display the revision and text the editor reports applying. Leave suggestions without that snapshot unconfirmed.
- Let the operator issue each suggestion explicitly. The demo observes real TUI drafts and sends advisory requests over IPC.

Add a usage recipe that opens the demo first and then the TUI, types an unsent draft, sends and accepts a suggestion, and observes the correlated snapshot. Then send a suggestion for an older revision and verify that it leaves newer typing intact. Submit separately to show where the game command actually enters the journal. Exercise the recipe in a packaged integration test using the practice game and the TUI in a pseudo-terminal.

Test startup with and without an existing draft subscriber, capability discovery and removal, timer coalescing, initial snapshot delivery, clearing and disconnect, hidden input transitions, directed suggestion delivery, a stale suggestion while typing, and the optional correlated snapshot after acceptance. Verify that replay contains no drafts or suggestions, and that accepting a suggestion cannot send a game command. Review the TUI interaction and protocol behavior before committing this increment.

## Approved add-on — Fetch one journal event

Add a read-only `get-event` request for a positive safe-integer `seq` in the running session. This lets an annotation or message reader resolve a reference without changing its live subscription or paging through surrounding history.

The request and response are IPC traffic only. They create no journal entries, consume no event sequence, allocate no client number, and leave the roster and subscriptions unchanged. Like `history`, the lookup can run on a one-shot connection or on a connection already following events. The requester matches the response by `id`.

### Draft wire shape

Return an `event-result` containing a single existing history item. On success this is the original event, including its original author and sequence. If the requested sequence is in a history gap, return that gap clipped to the requested position. The request below has two possible successful responses:

```jsonl
{"v":1,"id":"g1","op":"get-event","seq":42}
{"v":1,"id":"g1","type":"event-result","item":{"type":"event","event":{"v":1,"session":"01985f00-0000-7000-8000-000000000002","seq":42,"time":"2026-12-22T17:00:00.000Z","generation":1,"kind":"line","text":"Market Square","ending":"newline"}}}
{"v":1,"id":"g1","type":"event-result","item":{"type":"gap","from":42,"to":42,"reason":"not-recorded"}}
```

Use `bad-request` for malformed sequence numbers, `bad-position` for a positive sequence beyond the journal head, and the existing storage error semantics for a failed read. Follow explicit history visibility, including for directed messages. A lookup returns only the requested item.

### Implementation and checks

Reuse the running-session history reader for the single position, and share that lookup with annotation target validation where practical. Keep the existing bound on concurrent history reads per connection. Test a recent entry in memory, an older stored entry, a gap, a future sequence, a read concurrent with a live subscription, and repeated one-shot reads that leave the journal head and client roster untouched. Add one walkthrough step that fetches an annotation's target by sequence. The wire shape and scope were approved for implementation. Saved-session lookups can be considered separately.

## Approved add-on — Topic filters and publisher hints

Add optional `topics` to `subscribe` and `history`. Each filter matches its exact topic and dot-separated descendants, case-sensitively. For example, `map` matches `map`, `map.room`, and `map.room.isDark`, but skips `mapper` and `Map.room`. Multiple filters are ORed. Propose a nonempty list of at most 32 filters, each subject to the existing topic text rules. There is no special `*` syntax. To accept all topics, omit `topics`. Document that omission explicitly for both `subscribe` and `history`. An empty list is invalid.

`kinds` selects event kinds first. `topics` then narrows messages and annotations among those kinds, and selected events without a topic still pass. Apply both filters in live delivery, subscription catch-up, saved-session subscriptions, and history pages. `subscribe.last` counts only events eligible under the filters and ordinary recipient routing. Gaps retain existing behavior. `get-event` remains an exact lookup by sequence.

### Draft wire shapes

```jsonl
{"v":1,"id":"all","op":"subscribe","kinds":["message","annotation"]}
{"v":1,"id":"follow","op":"subscribe","kinds":["message","annotation"],"topics":["map"]}
{"v":1,"id":"page","op":"history","before":90,"kinds":["annotation"],"topics":["map.room"]}
{"v":1,"id":"topics","op":"advertise-topics","topics":{"message":["mapper.status"],"annotation":["map"]}}
{"v":1,"id":"topics","type":"topics-advertised","client":4}
```

`advertise-topics` replaces all hints on the calling connection. Accept only `message` and `annotation` keys, with the same prefix semantics as the filters and at most 32 hints across both kinds. An empty object withdraws all hints, and disconnect removes them. A successful nonempty declaration gives the connection a client number if needed. An empty withdrawal on a connection without a number is a no-op, with `client` omitted from the acknowledgement. The outer `id` is the caller's request ID. Include nonempty hints as optional `topics` on the publisher's entry in `status.connected`:

```jsonl
{"number":4,"name":"mapper","controlling":false,"topics":{"message":["mapper.status"],"annotation":["map"]}}
```

Hints are optional and advisory. Publishers can send undeclared topics. Readers choose filters independently, and a hint or topic match never changes direct message routing. Hints live in the roster and create no journal events. Use `status` for discovery in this increment. Subscriber-demand notifications remain separate.

### Demo and verification

Add a small Node TypeScript demo with publisher and observer modes, using the local practice game. The publisher advertises a subtree, then publishes matching and unrelated topics as messages and annotations. The observer discovers the hints in `status.connected` and uses a prefix to follow both event kinds. Show that a matching undeclared topic still arrives, unrelated topics are filtered out, and withdrawing the hints changes discovery while the subscription keeps working. Provide a short usage recipe.

Test exact and descendant matches, segment boundaries and case, multiple prefixes, mixed kinds, recipient filtering, catch-up and `last`, history paging and gaps, and unchanged exact lookup. Test hint replacement, withdrawal, disconnect, roster numbering, and no journal writes for hint changes. Run the demo as a packaged integration test. The shapes and scope were approved for implementation.

## Separate follow-up

Revisit demand tracking as a separate work effort. Explore whether the kernel can detect when an event or live message has no matching subscribers and notify the clients emitting it. Keep subscriber demand separate from recording. An emitter may still want to publish a journal event for history or replay even when nobody is following it live. This plan uses the startup roster check and leaves ongoing demand notifications for that follow-up.

## Review and handoff

The user approved autonomous implementation with a wire protocol commit followed by one commit for each demo. The wire protocol is in `08c905c`, the annotation demo in `5d998ae`, input drafts in the TUI and their demo in `b3d2d19`, and event lookup and topic discovery in `8532adf`.

The draft demo and TUI walkthrough exercise startup with and without a watcher, visible draft revisions, Telnet ECHO suppression, inline and full replacements, stale rejection, and separate submission against the practice fixture. The [usage guide](../../../docs/usage.md) describes both demos.

`npm run check` passed, including the runtime suite and all 117 packaged tests. Both example walkthroughs ran against local fixtures, with the input draft walkthrough using a pseudo-terminal.
