# Workplan for activities

**Status:** Complete, 2026-12-23. The user approved it for merging. It was merged onto `main` by fast-forward.

| Commit | Change |
| --- | --- |
| `002db4d` | Increment 1, the look, in `notebooks/activity-look/` |
| `265f64e` | Increment 2, the kernel |
| `eb2ebda`, `5d1f06d` | Increment 3, the TUI, and what the colors mean |
| `9867f23` in skeria-lostsouls | Increment 4, the position pane |
| `e662093` | `causedBy` on `send`, and lending control |

It follows the [client commands](../client-commands/workplan.md), whose rules it reuses.

## Goal

A client that does something over time can show it to everyone in the session, as one block that changes in place. A mapper's route is the first example: where from, where to, how far, and what is next. When it ends, one line of it stays in the transcript.

Automation is the larger reason. Whatever acts for the player, a script, a planner or a language model, should show what it is doing and why it stopped, in the same way.

This is the "live activity" region of atelier's `docs/TranscriptPresentation.md`: it is mutable while it runs, and becomes a stable entry when it ends.

**Decided by the user:** the block is pinned below the output while it runs, and collapses to one line or goes away when it is done. It is not part of the game's output, and not interactive for now. The start, the updates and the end are all logged, and an ID from the kernel ties them together. Stopping is a request to the owner, which ends the activity itself and can say why. There is one level at first, without closing the way to nested ones.

## Not part of this

- **Blocks of the game's own output,** such as rooms and combat. That interprets lines that exist already, and needs an observer. An activity is only what a client says about itself.
- **Driving:** a `/go` that walks by itself. See below for what this plan has to allow for.
- **Asking the player something,** such as to approve a command. An activity shows, and does not ask.
- **Expanding and collapsing by hand.** That would be state of the frontend alone, and needs nothing in the protocol.
- **General keys on the blackboard.** Activities are a second kind of live state that belongs to a client, after the lists of commands.

## Design

### Why not the progress of a call

A call of mode `task` has a start, progress and an end already. But only its caller sees the progress, and it is cancelled when the caller leaves. A route that was started from another terminal, or automation that nobody called, has no caller. So an activity belongs to the client that carries it out, and all may watch it. It can name the call that it came from as its cause.

### What an activity says

It carries meaning, and never layout, colors or control characters. A terminal, a graphical client and a language model read the same.

| Field | Example | Rules |
| --- | --- | --- |
| `kind` | `route` | Like the name of a command. For filters, and later for special views |
| `title` | `Route to Togrek` | Required, one line |
| `state` | `running`, `waiting`, `paused`, `attention` | `waiting` is for the game, or for something that the player has to do. `paused` goes on only when the player says so. `attention` means that something is wrong |
| `progress` | `{ "done": 23, "total": 37, "unit": "steps" }` | Optional. `total` can be missing |
| `fields` | `[{ "label": "From", "value": "the plains" }]` | Up to 6, each one line, in order of importance |
| `text` | `Next: go 9ne, ned, ei` | Optional, one line: what happens now |

### Protocol (version stays 1)

| Request | Purpose |
| --- | --- |
| `start-activity` with the fields above, and optional `causedBy` | Answered by `activity-started` with `activity`, its ID |
| `update-activity` with `activity` and the fields | The whole state again, except for the `kind` |
| `end-activity` with `activity`, `outcome`, `summary`, optional `reason` | The `outcome` is `done`, `failed` or `stopped`. The other two are one line each |
| `stop-activity` with `activity`, optional `reason` | From any client: ask the owner to stop it |
| `subscribe` with `activities: true` | At the start, the latest state of all that are running. What follows comes as events |

- **The ID is the `seq` of the event that started it,** as for calls. It is unique in the session and never used again. Every later event of the activity carries it.
- **Only its owner** can update or end it. It ends exactly once.
- **If the owner leaves,** the kernel ends it with the outcome `client-left`. If the session ends, all end with it. So nothing seems to run forever.
- **Each update is a whole state,** so that any one of them can be read alone, wherever a page of history begins.
- **Limits:** 4 running activities for each client, 200 characters for a line, 4 KiB for a state, and 10 updates in a second for each activity. More are refused with `too-many-updates`. The owner then sends its latest state a little later, so it should gather its changes in the first place.
- **No grant is needed,** because nothing goes to the game.
- **The kernel gives it no meaning.** It checks shapes, sizes and who owns it.

### Stopping

1. A client sends `stop-activity`. The kernel records who asked, and passes it to the owner as a message of its own, `activity-stop`. As with calls, the owner never acts on the recorded event, so replay stops nothing.
2. The owner stops in its own way, and ends the activity as `stopped` with a `reason`, such as "stopped by the player, 14 steps before Togrek".
3. An owner may go on for a while, for example to reach a safe place, and says so in an update. The kernel forces nothing.

`/unroute` does the same within the pane: it is a request, and the pane ends the activity. In the TUI, a built-in `/stop` does it for any activity, and for calls that are open. It replaces `/cancel`, which goes before it is released. With several, `/stop` lists them.

**A request is not a guarantee.** A client that is stuck does not answer it. What always works is taking control: the kernel then refuses the commands of the client that had it. The TUI should offer that when there is no answer after a few seconds. Commands that were sent already cannot be taken back.

### History

Everything is logged, in the one order of the session, among the lines and commands that it belongs to:

| Event | Content |
| --- | --- |
| `activity` | The start: the client, the first state, and `causedBy` |
| `activity-updated` | `activity`, and the whole state |
| `activity-stop` | `activity`, who asked, and the reason |
| `activity-ended` | `activity`, the outcome, the summary and the reason |

- **Live and history are the same.** Watchers get the updates as events, so there is no second path for them, and a slow reader misses nothing. The TUI draws only the latest.
- **Size:** an update takes about 330 bytes before compression, so 1,000 of them take about 0.3 MB. The limit on updates keeps a mistake from filling the history. The pane already waits until the rooms stop arriving, so a long `go` makes a few updates, and not one for each step.
- **An old activity is never shown as running.** `ske replay` leaves the updates out unless asked, since it is for reading.

### What caused what

`causedBy` is the `seq` of the event that led directly to this one, as in atelier's notes. The client supplies it. The kernel only checks that there is such an event in the session, and does not interpret it. Client identity left it for the time when there is automation.

```text
call /go Togrek          60098
└ activity               60100   causedBy 60098
  ├ activity-updated     60104   activity 60100
  ├ input "ne"           60105   causedBy 60104
  └ activity-ended       60171   activity 60100
```

- **In this plan,** only `start-activity` takes it. That replaces a field of its own for the call.
- **Later, `send` and `commit` take it, too,** and the `input` event keeps it. Then each command shows which activity sent it, and the update that it points to says why. That is a small change on its own, and comes with the first client that drives.
- **It is the direct cause, and not the group.** The group is found by following the links: an update has the ID of its activity. So a command can point to an update, or to the line of the game that set it off.
- **An accepted suggestion** is sent by the player, but comes from a client. A suggestion could carry a `causedBy` that the TUI passes on. To be decided with the change to `send`.

### Clients that drive, later

`/route` plans, and the player walks. A `/go` with the same parameter might walk by itself. It is not part of this plan, but the plan should carry it:

- **Taking control is the strongest sign.** The kernel already sends `revoked` with the reason `takeover`, and who took it, and refuses the client's commands from then on. A driving client stops sending at once and goes to `paused`, or ends as `stopped`, whichever fits: a walk can pause, a fight may be over.
- **It never takes control back by itself.** It goes on only when the player asks.
- **It looks again before it goes on.** The player may have moved, so what it knew is outdated.
- **It stops, too, when the place is unsure,** a step fails, or the game says something that it does not expect.
- **Control has one holder, and that is fine for now** (decided by the user on 2026-12-23). While a client drives, the player's own TUI cannot send, and Ctrl-T to type anything pauses the walk.
- **A chat pane will raise it again.** The user wants to move chats into a client of their own. Reading them needs nothing new, but sending one needs control like any command, so it would interrupt whoever has it. Ways to settle it, for a design of its own:
  - **Borrowing:** the holder lends control for one command and gets it back. Whoever drives has to hear of each command that others send. The recorded `input` events tell it already, but only afterwards.
  - **A pledge** by a client that its commands do not change the state of the game. Nobody can check it, and a mistake would hurt whoever drives.
  - **A pledge that the kernel can check (proposed):** the player lets a client send lines with certain beginnings, such as `chat `, without control. The kernel refuses anything else, never while input is hidden, and only whole lines between those of the holder. It stays free of any game's meaning, because the player names the beginnings. The holder keeps control throughout. What the game itself does with such a line, such as an alias on the server, stays the player's responsibility.

### Room for nested steps

There is one level now. These rules keep the way open:

- **IDs are unique in the whole session,** and not only within a client, so an activity can point to any other.
- **A `parent` with an ID can be added** to `start-activity` later. It is not the same as `causedBy`, which says why something began and not what it is part of. Clients ignore fields that they do not know, so an older TUI shows such a step as an activity of its own.
- **Steps are never a list within a state.** That would be a second way to say the same, with its own size limit, and a step could not have its own outcome or owner. `progress` is only a count.
- **Nobody may rely on there being one level,** for example by keeping one activity for each client.
- **To settle then:** what happens to the children when a parent ends or is stopped, whether a child may belong to another client, and how the limit of 4 counts them.

### The TUI

```text
You fly northward.
A plain near a river  [n, ne, e, s, w]
▌ Route to Togrek                              mapper
▌ 23 of 37 steps · From the plains · In Cimbra
▌ Next: go 9ne, ned, ei
lostsouls · in control
> _
```

- **Pinned between the output and the status line.** Output of a game never pauses, so within the output it would scroll away at once.
- **Three rows** with a colored bar at the left, which shows the state: cyan for `running`, yellow for `waiting`, gray for `paused` and red for `attention`. The last three have a mark, too, so that nothing depends on color alone.
- **Never more than 4 rows, or a quarter of the screen** if that is less. Rows are scarce in a multiplexer and on a phone. With several activities, the one that changed state last is open and the others take one row each. What does not fit is counted: `2 more running`.
- **On a small screen,** below 16 rows, each takes one row: `Route to Togrek · 23 of 37 steps`.
- **Its height changes rarely.** Rows that come and go move the output, which is hard to read. So it grows when it has to, and shrinks only when an activity ends. The place that is read in scrolled output does not move.
- **Drawn with the next frame,** whatever the number of updates.
- **When it ends,** the block goes, and one dimmed line joins the transcript: `-- Route to Togrek: arrived, 37 steps`. If there is a `reason`, it follows. The line comes from the event `activity-ended`, so it is there in older history, too.
- **It never takes the focus,** nor touches what is being typed.
- `ske play --plain` and the Telnet bridge print only the line at the end.

### The position pane as its first user (skeria-lostsouls)

| When | Activity |
| --- | --- |
| A route is set, by `/route` or `route.ts --show` | Starts, with where from and where to |
| A step is made | The steps that are left, the area, and the next command |
| The way is left, or the place is unsure | `attention`, with the reason. The same activity goes on with the new way |
| A closed door | `waiting`: "Open the door first" |
| Arrival | Ends as `done` |
| `/unroute`, `/stop`, or another route | Ends as `stopped`, with the reason and how far it was |

The pane keeps showing the route itself. With an older kernel it works as now. Then the answer to `/route` could be shorter, since the block says the rest.

## As built

These differ from the design above, or settle what it left open:

- **`type` and not `kind`** says what sort of activity it is, because events have a `kind` already.
- **What can change is in one object, `status`,** in requests, events and the list of what is running. So an update clearly replaces all of it.
- **The last event has the `title`,** so that a line for the transcript needs nothing else, also in old history.
- **A stop request is recorded and passed on once.** Repeating it does no harm. What is running says `stopping` from then on.
- **A client that joins gets one list,** at a point where all earlier events have been sent. So it never sees an update twice or misses one.

- **With `activities: true`, later events of activities come whatever `kinds` were chosen.** The TUI does not ask for their `kinds`, because `last` would count every update and so show less of the output.
- **At most one other activity has a row of its own** beside the open one. More are counted, which keeps to 4 rows.
- **The line at the end is missing** if the owner gave neither a summary nor a reason. If the owner left, there always is one.
- **`/stop` takes a part of the title.** An activity stands for the call that caused it, so that one thing is not listed twice.

### Lending control

Built on 2026-12-23 for `/goto` of skeria-lostsouls, the first client that drives.

- **`send` takes `causedBy`,** and the `input` event keeps it.
- **`ske play` lends control** without a change to the protocol. If a client that it has called takes control, `ske play` waits, and takes control back once the recorded `control` event says that this client released it. Leaving releases it, too. A client that was not called keeps what it took.
- **Ctrl-T asks first.** With its control gone, a client could not send what it takes to stop well, such as the game's own command for that. So the first Ctrl-T is a `stop-activity`, and only the second takes control.
- `examples/drive-client.ts` shows how such a client behaves.

## Increments

Each ends with all checks and the user's review before committing.

1. **A look first.** Done on 2026-12-23, with a program that drew the block from made-up states over scrolling text. The user chose the bar over a frame and a gauge, and found three rows, the warning states, the single row on small screens and the shift of the output good. The program stays in `notebooks/activity-look/` for reference.
2. **The kernel.** Built, in `src/service/activities.ts`: requests, events, limits, stopping, cleanup, `examples/`, `docs/client-protocol.md`.
3. **The TUI.** Built, in `src/tui/activity-board.ts`: the pinned block, the line at the end, `/stop`, `docs/usage.md`.
4. **The position pane:** the route as an activity. Built in skeria-lostsouls.

## Open questions at the time

1. **Does every ended activity deserve a line?** Proposed: yes, unless the owner ends it with an empty `summary`. A route that was replaced after a second would be noise.
2. **What does a restart of the pane look like?** With Ctrl-R its connection ends, so its activity would end as `client-left` and a new one would start: two entries for one route. Proposed: accept it at first.

**Settled by the user on 2026-12-23:** updates are logged, which also fits atelier's single ordered record. Stopping is a request, with `/stop` in place of `/cancel`. One level first. A client that drives notices when the player takes control, and pauses or stops. `causedBy` links commands to activities once clients send by themselves.

## Verification

- **Kernel:** each way to end, once each; a foreign or late update; the owner leaving; a stop that is followed, refused or ignored; a watcher that joins in the middle and gets each update once; a slow reader; limits; replay starts and stops nothing.
- **TUI:** with `PretendTerminal`: the block appears, changes and goes; several at once; small and narrow screens; scrolled output stays where it is; typing is untouched during many updates.
- **Pane:** the real pane and `ske play` with a pretend game, from `/route` to arrival, leaving the way in between.
