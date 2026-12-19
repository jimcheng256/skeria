# Stage 1 runtime and lifecycle findings

Approved · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md)

Measured with `tjs` 26.11.0 on macOS 26.7.4, x86_64. `npm run check` formats, lints, type-checks, builds `dist/skeria-probe` and tests that executable. The probe is test equipment, not the kernel.

## Result

txiki.js is suitable to continue with. The same ten runtime checks pass from source and in the compiled executable with no tools on the PATH. Network writes to a blocked peer are bounded, and `close()` always releases them.

## Rules for the adapters

| Observation | Rule |
| --- | --- |
| `writer.abort()` hangs while a write is blocked. `socket.close()` rejects that write with `ECANCELED` and settles `closed`. | Cancel with `socket.close()` and never wait for `abort()`. |
| A peer that does not read lets about 800 KB through on loopback TCP, then writes stay pending. Timers keep running. | Keep Skeria's own queue limits. A finished write means the system accepted the bytes, not that the server read them. |
| The first write after the peer closes can succeed; a later one fails with `EPIPE`. | Report command delivery as uncertain around a disconnect. |
| A peer that closes with unread data can appear as an ordinary end of stream or, as stage 4 found, as a reset error. | Do not rely on telling a clean close from a reset. |
| `close()` on a connection still being opened rejects `opened` with `ECANCELED`. | Use it for connect timeouts and cancellation. |
| `console.log` to a full pipe blocks the whole event loop. | The kernel never uses `console` after startup. Logs go to a file. |
| `tjs.stdout` does not block, but reports writes as done before delivery and loses them on exit. | Use stdout only for the single startup line. |
| An unhandled promise rejection ends the process with status 1. | Handle every background promise. |
| `datasync()` takes a median of about 21 ms, and 38 ms at worst in small samples. | Flush the journal in batches, never once per event. |
| `Intl.Segmenter` is absent. | No effect on the kernel, as expected. |

Half-close and read cancellation work as the plan needs. `TextDecoder` handles valid UTF-8 split between reads, but a damaged character can corrupt the non-ASCII text after it, so [stage 3](stage-3-telnet.md#filter-chain) does not use it for server text.

## Launch model

Approved: `serve` runs in the foreground, and `start` launches the same command detached and returns once it is ready.

- `tjs.spawn` has no detach option. The child calls `setsid` through FFI instead, which also works in the compiled executable. It ignores SIGHUP as well. With `setsid` removed, the probe still survived because of that, so the two protect independently.
- A terminal-closure test passes using a real pseudo-terminal. The detached probe has no controlling terminal and did not inherit an extra open file from the shell.
- In the foreground, closing the terminal causes a clean stop. SIGTERM from a parent process gives status 0, which suits a supervisor. launchd itself was not tried.
- `start` waits for one line on the child's stdout: ready, or the reason it failed. It gives up and kills the child after 5 s.
- `flock` through FFI prevents duplicates. Eight concurrent starts gave one winner. The system releases the lock after a crash, so the holder can safely replace a stale socket.
- The socket, lock and log are readable only by the user.

The FFI code is macOS-specific and confined to `src/runtime/darwin.ts`. Supporting Linux later means a second file like it.

## Not covered

- Behavior over a real network, in sleep and wake, or under memory pressure.
- Disk-full and permission failures while writing, which belong to stage 5.
- The stage 0 performance targets. Only the size is known: the probe is 6.4 MB against a target of 8 MB.

## Next

Stage 2: a scripted loopback server and the upstream transport adapter.
