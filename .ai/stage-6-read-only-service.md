# Stage 6 read-only service

Approved · 2026-12-19 · [Decisions](decisions.md) · [Workplan](workplan.md) · User documentation: [usage](../docs/usage.md), [client protocol](../docs/client-protocol.md)

## What exists

| Part | Purpose |
| --- | --- |
| `src/main.ts`, `src/cli/` | The `skeria` program: start, serve, stop, status, tail, list, replay |
| `src/kernel/` | Puts a running kernel together, with its socket, lock and log |
| `src/service/` | The client protocol and one `Client` for each connection |
| `src/telnet/escapes.ts` | The escape-sequence filter |
| `src/session/style.ts`, `styled-text.ts` | SGR styles, and text with its styles and controls beside it |
| `src/runtime/local-server.ts`, `launch.ts`, `output.ts`, `log-file.ts` | txiki.js adapters |

## Escape sequences and style

- The filter passes on only whole sequences. A newline, a carriage return, a new ESC, an impossible character or 4,096 characters end a broken one, so it cannot hide the text after it.
- A line's `text` is plain. `spans` hold the style and `controls` hold every sequence verbatim, with its position. `originalText()` rebuilds the line exactly. Only invalid UTF-8 is lost, as U+FFFD.
- A style stays in force across lines until the server changes it. Each line's spans include it.
- A line with more than 64 KiB of sequences is cut, with the ending `limit`.

## Delivery

A subscription is a position in the history. It moves on when the client has taken what came before, reading from memory or, if too far behind, from disk. There is no queue per client, no overflow and no handoff between replay and live. The workplan's test of a forced overflow became a test that a suspended client, far behind what memory holds, gets every event.

The unfinished line is not queued either. A slow client gets only the latest one.

**The server is held back if saving falls behind.** A burst could fill memory before storage took it, and events were then lost: 60,000 lines at once kept only 10,184. The session now pauses reading once half the memory holds unsaved events. It never waits for storage that has failed or stalled, so play continues as decided.

## Invariants

1. A slow, suspended or misbehaving client cannot delay the session or another client, or cost it more than about one batch of 64 KiB.
2. What a client receives is in order, and anything missing is an explicit `gap`.
3. A `tail` always agrees with the events sent before it.
4. Nothing a client can send reaches the game server.
5. On stopping, history is saved first. Clients then get what is left, for up to one second.

## Runtime findings

- **A client that disconnects before it is accepted ends the process** in txiki.js 26.11.0. macOS refuses `getpeername()`, and the runtime throws where nothing can catch it. `local-server.ts` overrides the internal method `_createAcceptedSocket` to drop such a client, and refuses to start if the method is missing. Check this at every runtime upgrade. A search of the issue tracker for `getpeername` found no report. None has been drafted.
- The runtime creates `~/.tjs` at startup. `TJS_HOME` moves it.
- `tjs.stdout` reports writes as done before they are delivered and loses them on exit. Commands write to `/dev/stdout` instead, in batches.

## Measurements

One run each, not the five that the [baseline](stage-0-baseline.md#targets-and-measurement) calls for.

| Measure | Result | Target |
| --- | --- | --- |
| Server to client, two live clients and one suspended, 1,000 lines | p50 0.6 ms, p99 1.2 ms, worst 32 ms | p50 2 ms, p99 10 ms |
| Catch-up, 10,000 events | 155 ms | 1 s |
| Memory after that run | 8 MB | 32 MB |
| Memory after a 60,000-line burst with a suspended client | 12 to 15 MB | 64 MB |
| Executable | 6.5 MB | 8 MB |

Saving a burst of 60,000 lines took 2.3 s, and following it from the start with `skeria tail` took 4.9 s.

## Evidence

- Built-program tests run `dist/skeria` with every XDG variable and `TJS_HOME` pointing into a temporary folder, against a local server.
- 1,000 random streams of text and sequences rebuild exactly, whole and one character at a time.
- 23 deliberate faults were tried in the service, session, history and rendering code. Nine went unnoticed at first. New tests catch eight of them. The ninth, not freeing a finished subscription early, is covered by a second cleanup right after it.

## Not done yet

- Reconnecting without a restart. Planned for stage 7, with sending commands.
- `probe/` still has its own copy of the launch code from stage 1.

## Next

Stage 7: controlled input.
