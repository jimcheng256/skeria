# Workplan: clients that say who they are

Agreed and completed 2026-12-20 · [Handoff](../../handoff.md) · [Decisions](../../decisions.md) · [Architecture](../../architecture.md)

## Goal

A client can tell the kernel who it is, in a name it chooses and may change. The kernel numbers every connection, records when a named client arrives, renames itself and leaves, and records which client caused each event that a client causes: taking and giving up control, commands, GMCP messages, lent window sizes, committed prompts and disconnecting. `status` lists the clients that are connected, and a client that loses control learns who took it.

This comes before the [Telnet bridge](#left-for-later), whose MUD clients would each identify themselves, but it is useful without it: today the history says that grant 3 took control from grant 2, and not that the TUI took it from a script.

## Before implementation

- **Clients are anonymous.** The kernel sends `hello` first, with the session's ID, its name and its latest event. No request carries anything about the client.
- **`status` counts clients** in `clients`, and says only whether one has control, in `controlled`.
- **Events say little about who caused them.** `control` events have a grant number. `input` and `gmcp` events have the grant and the client's own `request` ID. The `ske` clients begin their request IDs with a random prefix, to recognise their own commands, but the kernel does not interpret it. A `window` event says whether a size was lent, not by whom. A line ending in `committed` does not say which client committed it, and a `connection` event closed with `requested` does not say who asked.
- **`revoked`** gives the grant and the reason, `takeover` or `connection-ended`, but not who took control.

## From atelier

The [knit record design](../../../../atelier/docs/KnitRecordAndBus.md#the-record) worked out the same question for knit's event-sourced log. This plan takes from it:

- **An origin with a number and an optional name.** knit's `Origin` was `{ kind: "client"; id: number; principal?: string }`: the hub numbers each connection, and a client may add a principal. Here, the number tells apart every connection, and stays the same for as long as it lasts, while the name is the client's to choose and change.
- **Attribution is supplied by the client and not interpreted.** The kernel stores, orders and attributes; it never decides anything by a name. This matches "all clients are trusted".
- **Every event that a client causes carries its origin,** so a reader can filter the history by client, and can tell apart two clients of the same name.
- **The connection lifecycle is in the log.** knit's design made it part of the shared state that its log records. Here, a named client's arrival, renaming and departure are events.

It leaves for later knit's `causedBy`, a reference that a client supplies to the event that led to its input, and its bus, blackboard and provider registrations. Those belong to automation, which is not planned yet.

## Terms

- **Client number:** given by the kernel to each connection, counting up from 1 in each kernel run. It never changes while the connection lasts, and is never reused in that run.
- **Client name:** chosen by the client with `identify`, and changed by sending it again. A label for people and tools. Two clients may have the same name.
- **Origin:** the client number, and the name if it has one, recorded on an event that the client caused.

## The design

### In the client protocol

- **`hello` gains `client`,** the connection's number, so that a client can recognise its own events without a prefix of its own.
- **`identify { name }`** gives the connection a name, or a new one. The answer is `identified`, with the client's number. A name has 1 to 64 Unicode code points. Control characters (C0, DEL and C1) and unpaired surrogates are invalid. Sending the same name again changes nothing and records nothing. The number never changes.
- **`status`** keeps `clients`, the count, and gains `connected`: one entry for each client, `{ number, name?, controlling }`, in the order they connected. It includes the client that asked.
- **`revoked`** gains `by`, the origin of the client that took control, when the reason is `takeover`.

### In the history

Every event that a client causes gains `client`, the origin: `{ number, name? }`.

| Event | Caused by |
| --- | --- |
| `control` acquired | The client that took control |
| `control` released | The client that gave it up |
| `input` | The client that sent it. It keeps `grant` and `request` |
| `gmcp` sent | The client that sent it |
| `window` lent | The client in control that lent it. A size from the preset has no origin |
| `line` committed | The client that committed the prompt |
| `connection` closed, `requested` | The client that asked, as with `ske disconnect` |
| `client` | The client itself. See below |

- **A `client` event records each named client's lifecycle:**
  - `state: "identified"`, with its `name`, when it first identifies and each time it changes its name;
  - `state: "left"` when a client that identified disconnects.

  A named client still attached during orderly shutdown records `left` before the history closes. A connection that never identifies, such as `ske status`, records none. The kind is in the history and in `ske replay --json`, but not among the kinds that `ske play` and `ske tail` show, as with `window`.

- **Events that no client caused have no origin:** output, options, the kernel's own GMCP messages, `input-failed`, a connection that the game or the network ended, and a stop by a signal.
- **Older events have no origin either,** so the field is optional. The record version stays 1, and so does the protocol's.
- **Names are recorded where they are used,** not only in `client` events, so that a reader of one event, such as `ske replay --json | jq`, needs no other. After a rename, later events carry the new name.

### In `ske`

- **Long-lived commands identify themselves:** `ske play` on the whole screen, including after choosing a session in plain `ske`, as `ske play`; `ske play --plain` as `ske play --plain`; and `ske tail` as `ske tail`. The TUI identifies each new connection, after Ctrl-R and after a rejoin.
- **One-shot commands that cause events identify too,** so that the history says what they were: `ske send` and `ske disconnect`. Queries such as `status` and `list` cause no events, and do not identify. Neither do `ske stop` and `ske shutdown`, which end a kernel with a signal, so that what the history records is a stop, not a client's request.
- **Names are the command as typed,** without a process ID or terminal. The client number tells apart two of the same name, for people and for programs.
- **Who took control is named.** The TUI's status line says `ske play --plain took control`, and plain play prints `-- ske play took control`, instead of `another client`. A client without a name is `client 7`.
- **`ske status`** lists the connected clients, with their numbers and names, and which has control. `--json` passes on `connected`.

## Increments

0. **This workplan.**
1. **The kernel.** Client numbers, `hello.client`, `identify` and `identified`, renaming, `client` events, the origin on each event above, `connected` in `status`, `by` in `revoked`, and `docs/client-protocol.md`. Unit tests for the rules on names, and service tests for each event's origin.
   Implemented in `8de96dd`.
2. **The `ske` clients.** Identifying in the TUI, plain play, `tail`, `send` and `disconnect`; naming who took control; `ske status` listing clients. Packaged tests, and `docs/usage.md`.
   Implemented in `fabe9f3`.
3. **Documentation.** The architecture, the decisions and the handoff.

All increments were reviewed. The handoff check passed, including 108 packaged tests.

## Verification

- **Names:** the shortest and longest, one too long, empty, control characters, and a name that is not a string. A rename records a `client` event and changes the name on later events but not earlier ones; the same name again records nothing; the number stays.
- **Lifecycle:** a named client records `identified` and then `left`; a connection that never identifies records neither.
- **Numbers:** they count up from 1, are never reused after a client leaves, and appear in `hello`.
- **Each attributed event** carries the right origin, with and without a name, and output carries none. Two clients of the same name are told apart by number.
- **`status`** lists clients in order, with the one in control, and forgets one that leaves.
- **`revoked`** names who took control.
- **`ske`:** the TUI and plain play identify, and the TUI identifies again after reconnecting and rejoining; `ske tail` identifies; `ske send` identifies, and its `input` event says so; `ske status` does not identify, and records nothing. The TUI and plain play name who took control. `ske status` lists the clients.

## Decisions in this plan

1. Every connection has a number, given by the kernel, counting up and never changed or reused within a kernel run.
2. A name is a label, chosen by the client, which may change it at any time. The kernel never interprets it, and names need not be unique.
3. Every event that a client causes records its origin, with its name at the time if it has one.
4. A named client's arrival, renaming and departure are `client` events. Names are advisory display labels. A rejoin gives the new socket its own number, and in-flight commands still reconcile by request ID.
5. Long-lived `ske` commands, and one-shot commands that cause events, identify with the command's name as typed. Queries do not.
6. The record and protocol versions stay 1; the new fields are optional.

## Open questions

None at present. The questions on one-shot commands, the names of `ske`'s clients and the lifecycle are settled in decisions 4 and 5.

## Left for later

- **A Telnet bridge** for traditional MUD clients, each of which would identify itself, for example as `telnet 127.0.0.1:52344`.
- **`causedBy`,** a reference that a client supplies to the event that led to its input, for scripts and automation.
