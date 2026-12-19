# Stage 7 controlled input

Approved · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · User documentation: [usage](../../../docs/usage.md), [client protocol](../../../docs/client-protocol.md)

## What exists

- `src/session/control.ts` decides who may send. `src/session/session.ts` sends, and commits prompts.
- The service has new requests: acquire, release, send, commit and disconnect.
- `ske play` is a minimal interactive client. `send` and `disconnect` each do one thing and exit.

## Control

A client needs a grant to send. One client at a time has one, and any client may take it.

1. **Grant numbers are never reused in a session.** Every send names its grant, so a client that was suspended during a takeover cannot act on its old one.
2. **A takeover discards what the last holder still had queued.** The check is repeated as each command leaves the queue. A write already under way completes.
3. **Releasing control or leaving does not discard.** Commands accepted before that are still sent, in order.
4. **The end of a connection ends control.** Nothing queued for one connection reaches the next, as since stage 2.
5. **Committing a prompt and disconnecting need no grant.** The first sends nothing. The second names its connection.

Gaining and releasing control are recorded as `control` events. Each `input` event has its `grant` and the client's request ID. Control lost when a connection ends has no event of its own.

## Acknowledgement and doubt

| Message | Meaning |
| --- | --- |
| `accepted` | Recorded under this `seq`, and queued |
| `settled`, `written` | The system took every byte. The game may not have |
| `settled`, `discarded` | Nothing was sent |
| `settled`, `uncertain` | The connection ended partway through |

**The kernel never resends and does not look for duplicates.** Two sends are two commands. A client that loses its connection before the answer reads the history after its cursor and looks for its own request ID in an `input` event. If it is there, the command was accepted. This is why IDs should be unique.

**Commands may fill half of the write queue,** 32 KiB, if the game stops reading. After that they are refused with `backlog`. Before, they filled the queue, which ended the connection.

## Committing a prompt

A request names the `generation` and `revision` of the tail that the client saw. It is refused with `stale-tail` if the tail has changed or ended, if part of a character or escape sequence has arrived since, or if part of a read is still waiting for room. The line's ending is `committed`.

If the game then ends the prompt with a newline, an empty line follows, as after a marked prompt.

## The play client

- It asks for control once the game is connected, and takes it from another client only with `--take`.
- The terminal edits lines until the game turns on ECHO. Then the client reads single keys and shows nothing, which keeps passwords off the screen.
- Output that arrives while the player is typing appears in the middle of the typed line. A full terminal client is later work.

## The end of a session

Revised on 2026-12-19 after the user's first tests, replacing a `connect` request that reused a session: a session ends when its connection does. The kernel records the close, saves the history, sends clients `bye` and exits. `ske list` shows only current sessions, and `ske list --all` every saved one. Since a failed attempt also ends the kernel, `ske start` waits for the connection and reports a failure itself.

The generation number stays in the record and the protocol, although it is now always 1. If storage is failing when the connection ends, the last events are lost, because the kernel no longer stays to retry.

## Shutting down

Each session has its own process, so there is no single daemon. `ske shutdown` stops them all, in the same way as `ske stop`: the game connection is closed, the history saved, and every client told with `bye`. If any session is connected or connecting, or does not answer, it stops none unless `--force` is given. A process that does not answer is reported and never killed.

## Measurement

One run of 1,000 commands at 20 per second, with one client following and one suspended, while other tests were running: p50 0.5 ms, p99 2.5 ms, worst 7.8 ms. The target is p50 2 ms and p99 10 ms.

## Evidence

- Two contenders, a takeover from a client that reads nothing, its late commands, a disconnect during a write, and replays during live play all leave the fixture server with exactly the expected commands.
- The built program was tested with a player suspended by SIGSTOP. Another client took control, and the player was told when it resumed.
- In a pseudo-terminal, a password typed with a correction reached the server, and appeared neither on the screen nor in the history.
- 22 deliberate faults were tried. Three went unnoticed at first, and new tests catch them.

## Next

Stage 8: independent clients, packaging and the full measurements.
