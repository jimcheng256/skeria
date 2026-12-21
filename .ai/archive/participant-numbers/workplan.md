# Workplan: numbers for clients that take part

Agreed and completed 2026-12-21 · [Handoff](../../handoff.md) · [Decisions](../../decisions.md) · [Architecture](../../architecture.md) · [Client identity](../client-identity/workplan.md)

## Goal

Only clients that take part in a session get a client number. A connection that only asks questions, such as `ske status`, `ske list`, `ske stop` or the TUI's start screen, gets none, uses none up, and is not listed among the session's clients. So `ske status` run again and again no longer shows `client 1`, `client 2`, `client 3` for itself, and the numbers in `status` and in the history count the clients that took part.

## Before implementation

- **The kernel numbers every socket it accepts,** in `Service.accept`, and sends the number in `hello`. See [client identity](../client-identity/workplan.md), decision 1.
- **`status` lists every connection,** the requester included, in `connected`, and counts them in `clients`.
- **Every short-lived query uses a number up.** `ske status` connects, asks for `status` and disconnects. `ske list`, `ske stop`, `ske shutdown` and the start screen do the same for every running kernel.
- **Only the bridge reads `hello.client`,** to recognise itself as the holder of control. `ske` and the TUI do not.

## The design

### Taking part

A connection takes part from its first request that can cause an event or that other clients can see:

| Request                                  | Why                                                           |
| ---------------------------------------- | ------------------------------------------------------------- |
| `identify`                               | It names itself, which records a `client` event               |
| `subscribe`                              | It follows the session                                        |
| `acquire`                                | It asks for control, which other clients see                  |
| `commit`, `disconnect`                   | They record events with its origin                            |
| `resize`                                 | It lends a size, which can be recorded as a `window` event    |

`send`, `gmcp` and `release` need a grant, so a connection that makes them takes part already. `status`, `sessions` and `history` are questions. They never give a connection a number, and neither does `unsubscribe`, which needs a subscription.

### In the client protocol

- **`hello` no longer has `client`.** A connection has no number when it is greeted.
- **`identified` keeps `client`,** and **`acquired` gains it,** so that a client that takes control without naming itself learns its number.
- **`status.connected` lists the clients that take part,** in the order they began, and `clients` counts them. A connection that only asks for `status` is not among them.
- **The limit of 32 still counts every socket,** so that questions cannot get around it.
- **The protocol version stays 1.** `hello.client` was added on 2026-12-20, and nothing outside this repository is known to read it.

### Numbers

- **A number is given when a connection first takes part,** counting up from 1 in each kernel run, and is kept for as long as the socket lasts. It is never reused. This revises [client identity](../../decisions.md#2026-12-20-client-identity-and-attribution) decision 1, under which every accepted socket had one.
- **The history does not change.** Every event that a client causes already comes after it has taken part, so it always has a number.

### In `ske`

- **The bridge** learns its number from `identified`, which it sends first. Nothing else in `ske` changes.
- **`ske status`** lists only the clients that take part, so it no longer lists itself.

## Increments

0. **This workplan.**
1. **The kernel and the protocol.** Numbers given on taking part; `hello` without `client`; `acquired` with it; `status` listing participants only; the bridge reading its number from `identified`. `docs/client-protocol.md`. Service tests for each request in the table, for questions that take no number, and for the limit of 32.
   Implemented in `90035c1`. `KernelClient.identify` now returns the number. `ske list` and `ske shutdown` no longer subtract one from each kernel's count for themselves. Packaged tests that counted the asker among the clients were corrected, and a new one checks that `status` and `list` use no numbers up.
2. **Documentation.** `docs/usage.md` where it describes `status`, and the architecture, decisions and handoff.
   Implemented in `3edaec9`.

All increments were reviewed. The handoff check passed, including 110 packaged tests.

## Verification

- **Questions:** `status`, `sessions` and `history` from a fresh connection give no number, do not appear in `connected`, and leave the next participant's number unchanged.
- **Taking part:** each request in the table gives a number at once, and the next one along. A second request keeps it.
- **`acquired`** carries the number, for a client that never identified.
- **`status`** from a participant lists it; from a question, does not list the asker.
- **The limit:** 32 sockets that only ask questions still fill the kernel.
- **Packaged:** `ske status` run twice lists no client for itself, and a later `ske send` is client 1.

## Decisions in this plan

1. **A client number names a client that takes part in a session,** not every socket. It is given on the first request that can cause an event or that other clients can see. (User, 2026-12-21.)
2. **`hello` no longer carries the number.** `identified` and `acquired` do. The protocol version stays 1. (User, 2026-12-21.)
3. **`status` lists only the clients that take part.** (User, 2026-12-21.)
