# Stage 2 upstream transport

Approved · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · [Runtime findings](stage-1-runtime.md)

## What exists

- `src/transport/upstream.ts` owns one upstream connection: its state, generation, write queue and deadlines. It uses no runtime-specific API.
- `src/runtime/tcp.ts` dials plain TCP, trying each resolved address in turn.
- `src/clock.ts` is the only source of timers for the transport.
- `test/txiki/` holds the scripted loopback server, a hand-driven clock and the synthetic dialogue. These tests run inside txiki.js with real sockets.

## Invariants

1. **States move one way.** `idle → connecting → connected → closing → closed`. An attempt that fails goes from `connecting` through `closing`. `closed` carries one cause, and the first cause wins.
2. **Nothing reconnects by itself.** `connect()` is allowed only from `idle` or `closed`, and starts a new generation.
3. **Queued writes belong to one connection.** The queue lives with its connection, and each write names its generation. Neither a late write nor late data can cross to a replacement.
4. **Each write has one outcome.** `written` means the system accepted the bytes, not that the server read them. `discarded` means none were handed over. `uncertain` means the connection ended partway. Nothing is resent.
5. **Queued bytes are bounded** at 64 KiB, including the write in flight. Exceeding that closes the connection with `write-overflow`.
6. **`closed` is reported only after the socket is released.**

## Choices worth knowing

- `close()` on a live connection sends what is queued, half-closes, and keeps delivering server output until the server finishes or 2 s pass. The output that follows `quit` is therefore kept.
- `close()` during an attempt cancels it at once. The connect deadline is 10 s and covers every address, so one silent address can use all of it.
- The observer runs synchronously, and the next read waits for it.
- A name lookup cannot be cancelled. Its result is ignored, and no socket is opened.

## Evidence

- The synthetic dialogue crosses intact with the server sending one byte at a time. Replies and commands in that test are scripted; the protocol layer is stage 3.
- 205 rounds of cancel, server close and client close end with the same number of open descriptors as after warm-up, and no timers.
- Breaking the transport in ten ways, one at a time, made the tests fail each time. Two of those changes first went unnoticed and led to fixes: the runner now fails a case that never finishes, and the address-order test no longer depends on system name resolution.

## Not covered

- Real networks, sleep and wake, and the stage 0 latency targets.
- A lookup that never answers. Cancellation during lookup is covered.

## Next

Stage 3: the Telnet tokenizer, option state and text decoding, checked against the synthetic dialogue.
