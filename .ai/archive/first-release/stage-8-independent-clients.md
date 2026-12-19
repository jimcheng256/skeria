# Stage 8 independent clients and packaging

Approved · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · [Overview](../../overview.md) · User documentation: [usage](../../../docs/usage.md)

## What exists

- `examples/practice-game.ts` is a small local game with a login, four rooms and prompts marked with EOR. The tests use it, and so can a person.
- `examples/room-observer.ts` is a separate client. It derives the current room and a map from the events, and keeps its checkpoint in its own file.
- `test/scenario.test.ts` plays the overview's scenario against an installed copy of `ske`.
- `test/measure.ts`, run with `npm run measure`, measures the built program.

Both examples run under Node.js and share no code with the kernel. They show that a client needs only the protocol.

## The scenario

`ske` is installed with the install script into an empty folder. Then, over one connection and one login:

1. A player logs in and walks while the observer follows.
2. The observer is suspended. The game negotiates an option and gets its answer, and the player walks on. Resumed, the observer catches up.
3. The observer is killed. The player walks on. A new observer starts from the checkpoint and reaches the right room and number of moves.
4. Both clients are killed. The game goes on, and a new player and observer attach and see what they missed.
5. A second observer that reads the whole history at once ends with exactly the same state.

The game received each command exactly once. Replaying the history sent nothing. The password is in none of the files.

The stage 0 session also gives exactly the specified record and bytes through the built program, sent whole and one byte at a time.

## Measurements

Five runs each on the [reference machine](stage-0-baseline.md#targets-and-measurement), macOS 26.7.4 with txiki.js 26.11.0, 2026-12-19.

| Measure | Median run | Worst run | Target |
| --- | --- | --- | --- |
| Game to client, p50 | 0.75 ms | 0.77 ms | 2 ms |
| Game to client, p99 | 2.2 ms | 2.5 ms | 10 ms |
| Client to game, p50 | 0.58 ms | 0.60 ms | 2 ms |
| Client to game, p99 | 2.3 ms | 2.5 ms | 10 ms |
| The same four, one client suspended | 0.76, 2.0, 0.55, 2.4 ms | 0.82, 2.6, 0.56, 2.4 ms | as above |
| Memory, idle for 60 s with two clients | 5.6 MB | 5.6 MB | 32 MB |
| Memory, 180,000 events, one client suspended | 13.2 MB | 13.3 MB | 64 MB |
| Catch-up, 10,000 events | 202 ms | 207 ms | 1 s |
| Start after a crash with 103 MB of history | 37 ms | 43 ms | 5 s |
| Executable | 6.5 MB | 6.5 MB | 8 MB |

How this differs from the agreed method:

- **The hour of traffic was compressed.** The same 180,000 events were sent as fast as the kernel took them. This shows the effect of volume, not of time passing.
- **Latency and idle runs shared the computer,** fifteen kernels at once, which were nearly always waiting.
- **The queue per client was not measured,** because there is none. The kernel encodes one batch of about 64 KiB for each client and waits until it is taken. A single event can exceed that.
- **Start does not read old history,** so its time hardly depends on size. Reading the damaged session from event 300,000 with `ske replay --json` took 6 to 7 seconds.

## Found on the way

**A slow reader made `ske replay` and `ske tail` fail with `EAGAIN`.** The output pipe is in non-blocking mode, so a full one is an error. A long replay into `less` would have been cut off after about 64 KB. Output now waits and tries again.

## Unresolved limitations

- A crash of the kernel loses the game connection, and perhaps events not yet handed to macOS. A power failure may lose more. See [future concerns](../../decisions.md#future-concerns).
- History and logs grow without limit.
- GMCP, CHARSET, TTYPE, NAWS and MCCP2 are refused. They come in [stage 9](workplan.md#9-add-optional-protocols). So does any encoding other than UTF-8.
- Output that arrives while a player types in `ske play` appears in the middle of the line.
- 32 clients can connect. When they have, `ske status`, `stop` and `shutdown` cannot, either.
- The workaround for early disconnects depends on txiki.js internals, and must be checked at every upgrade.
- Tested only on macOS on this machine.

## Next

This completes the first release. Stage 9 adds optional protocols, which come before any more experiments with live servers ([decision 11](../../decisions.md)).
