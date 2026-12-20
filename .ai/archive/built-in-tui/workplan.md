# Workplan: a small built-in TUI for `ske`

Complete, archived 2026-12-19 · [Overview](../../overview.md) · [Architecture](../../architecture.md) · [Decisions](../../decisions.md)

## Commits

| Increment | Commits |
| --- | --- |
| 0 and 1. Workplan and foundation | `18452d6` |
| 2. `ske play` as the TUI | `0a7a294`, `c007cf6` |
| 3 and 4. Plain `ske`, and the documentation | `f261d76` |
| Found on the way: the recovery step of `npm run measure` | `6ee13ed` |

## What differed from the plan

- **One screen serves both parts.** The start screen hands the open screen to the session, so the shell does not flash up in between.
- **The start screen draws its own list** instead of using Pi TUI's `SelectList`, so that sessions and fields form one column to move through.
- **Every underline is drawn as a single one** in the TUI, because Pi TUI loses styles with the other codes where it wraps a line.
- **The terminal must not be asked to report key releases.** Pi TUI's `matchesKey()` takes one for another press. The spike had this fault, too.
- **Ctrl-C during `ske start` now stops the kernel that it is launching.** Cancelling from the TUI needed that.
- **`script` needs `cat` in front of it in the tests,** because Node's pipes are sockets, which it refuses.

The final measurements met every target: 6.8 MB idle, 14.2 MB under load, and a 6.9 MB executable.

The plan as it was approved follows.

## Context

In `ske play`, output that arrives while you type lands in the middle of your line. The Pi TUI spike showed that a scroll area above a composer works on txiki.js, and recommended a separate program. You would rather have a small client built into `ske`. That still respects the reason for separation: the UI is bundled in the same executable but never runs in a kernel process, and the kernel is already detached (`setsid` in `src/kernel/serve.ts`), so closing the UI never ends a session.

Your decisions:

- `ske play NAME` becomes the TUI. There is no `ske view`.
- Plain `ske` opens a start screen: running sessions, plus a form for a new one. Leaving a session returns to the shell.
- Approved packages, at exact versions: `@earendil-works/pi-tui` 1.10.0 (brings `get-east-asian-width`, `marked`, `marked-cjk-friendly`) and `unicode-segmenter` 0.17.3.

## What the user sees

| Command | In a terminal | Otherwise |
| --- | --- | --- |
| `ske` | Start screen | Usage and exit code 64, as now |
| `ske play NAME` | TUI | Today's line client, unchanged |
| `ske play NAME --plain` | Today's line client | The same |

- "In a terminal" means that stdin and stdout are both terminals and `TERM` is not `dumb`.
- `--take` and `--last` still work. `--last` defaults to 1,000 in the TUI and stays 20 in the line client.
- **Session screen:** output, a status line and the composer, with the spike's keys: ctrl+t takes or gives back control, ctrl+c clears the input or leaves, ctrl+d leaves. Hidden input shows dots. When the session ends, the output stays readable until you leave.
- **Start screen:** choose a session, or fill in name, host and port. While connecting it says so, and ctrl+c cancels. A failure is shown in the form, which keeps what was typed.

Not included: search, loading older history, reconnecting, sending window size, ctrl+z, remembering hosts, and returning to the list from a session.

## Processes

The TUI and the kernel are always distinct processes, even though they are the same binary.

```text
ske (TUI) ──runs──> ske start ──runs──> ske serve --detached
    │               exits once ready      │ own session, parent is launchd
    └───────────── Unix socket ───────────┘
```

- **The Unix domain socket is the only interface between them.** Everything the TUI knows about a session or does to it goes through the client protocol in `docs/client-protocol.md`. It gets no private messages, shared memory, pipe or direct reading of history. If it needs something that is missing, the public protocol gains it.
- **A kernel started from the TUI is detached and has no link to it.** `setsid` alone is not enough: the kernel would remain the TUI's child until the TUI exits. So the TUI runs `ske start`, which launches the kernel and exits, and launchd becomes the kernel's parent at once. The TUI then connects to the socket exactly as `ske play NAME` does.
- **The only other contact is the startup report:** ready, or why it failed, passed on by `ske start` before it exits.

## Design

- **An ESLint rule keeps that boundary.** `src/tui/` may not import `src/kernel/serve.ts`, `src/kernel/live-session.ts`, `src/storage/`, `src/transport/` or `src/telnet/` (except `utf8.ts`, a pure decoder that keyboard input needs), nor anything but types from `src/session/`. Shared helpers that only compute something, such as socket paths, event descriptions and limits, come through `src/cli/`.
- **`src/tui/` holds all UI code and every Pi TUI import.** `src/main.ts` and `src/cli/commands.ts` reach it only through `await import("../tui/…")`. The spike's `setup.ts` replaces global timers and `queueMicrotask`, so it must never be evaluated in `ske serve`. An ESLint `no-restricted-imports` rule forbids static imports of `src/tui` and Pi TUI from elsewhere.
- **Port these from `notebooks/pi-tui-txiki/src/`,** to the main project's lint rules and `@txikijs/types`: `setup.ts`, `segmenter.ts`, `stand-ins/node.ts`, `txiki-terminal.ts`, `screen.ts`, `secret.ts`, `lists/virtual-list.ts`, `lists/list.ts`, and `play-it.ts` as `session-screen.ts`. The notebook itself stays as it is.
- **Change while porting:**
  - The screen restores the terminal and then settles a promise, instead of exiting. `main.ts` keeps control of messages and exit codes.
  - Keyboard input is decoded with `Utf8Filter`, not `TextDecoder` (decision 20).
  - Drop the measuring code (`delays`).
- **Reuse instead of porting:**
  - `KernelClient` (`src/cli/kernel-client.ts`) replaces the spike's `protocol.ts`.
  - `src/cli/render.ts` replaces `styled.ts`: export its event descriptions and a function that styles one line. Check that Pi TUI wraps its underline codes (`4:3`) correctly, and `NO_COLOR` applies to game text.
  - Move the ordered, bounded sending of commands out of `Player` in `src/cli/play.ts` into `src/cli/command-queue.ts`, for both clients. The spike could interleave two quick submissions. In the TUI, lines that were refused return to the composer. Commands are never resent by themselves.
- **Start screen (`src/tui/start-screen.ts`):** Pi TUI's `SelectList` and `Input`.
  - Move `inspectAll`, `isInUse` and what they need from `commands.ts` to `src/cli/kernels.ts`, for both `ske list` and this screen.
  - Validate the form with `endpointFor` and `parsePort`, then call `launch()` (`src/runtime/launch.ts`) with `start … --detached`. With that internal flag, which `serve` already has, `start` reports in the same JSON form, so `launch()` can read it unchanged.
  - **Cancelling must not leave a kernel behind.** Give `launch()` an optional `AbortSignal` that sends SIGTERM to `ske start`, which then stops the kernel it is launching. The TUI's timeout must be longer than that of `ske start`, so that the inner one always acts first.
- **Build:** add the spike's `--alias` flags to the `ske` build in `scripts/build.sh`, and to `scripts/test-runtime.sh`.

## Increments

Each is left uncommitted for your review.

0. **Workplan.** Copy this plan to `.ai/workplan.md` and link it from `.ai/handoff.md`. Add the decisions to `.ai/decisions.md`: the built-in TUI, the Unix socket as its only interface to a separate and unparented kernel process, the first runtime packages, and what `play` and plain `ske` do.
1. **Foundation, the go/no-go point.** Add the packages, port the terminal, screen and list, and load them by dynamic import. Compare `ske serve` before and after: resident memory, start time and executable size, against the targets in `.ai/architecture.md` (32 MB idle, 8 MB executable). If bundling defeats lazy loading or a target is missed, stop and bring you the numbers.
2. **`ske play` as the TUI.** Extract the command queue, add the session screen and `--plain`.
3. **Plain `ske`.** Extract the kernel list and launcher, add the start screen and cancelling.
4. **Finish.** Update `docs/usage.md`, `README.md`, the usage text in `main.ts`, and `.ai/` architecture and overview. Then you try it by hand. With your confirmation, archive the workplan with its commit hashes.

## Verification

- `npm run check` at each increment, and `npm run measure` after 1 and 4.
- **Unit tests** in `test/txiki/`: the virtual list (port the random check from `list-check.ts`), segmenter, hidden input, command queue (order, backlog limit, lost control, refusal), terminal detection, form validation, and cancelling a launch.
- **Tests of the built program** in `test/tui.test.ts`, with `world()` from `test/world.ts`. `/usr/bin/script -q /dev/null` gives a pretend terminal without a new dependency. I checked that it works from a pipe and accepts a size set with `stty`. Port the cases of `drive-play-it.py`:
  - Colors, and an unfinished line finished in place
  - Output arriving while typing leaves the draft intact
  - Passwords are never drawn
  - Takeover, the session ending, and a killed kernel
  - The terminal is restored after leaving, SIGTERM and a crash
- **The point of the feature:** start a session from plain `ske`. While the TUI still runs, check that the kernel has another process ID, parent 1 and its own session. Then close the terminal (SIGHUP), and in another run kill the TUI with SIGKILL. Each time the kernel must stay connected, and `ske play` must join it again.
- **Cancelling while connecting** leaves no `ske start` or `ske serve` process and no held lock.
- Existing piped `play` tests in `test/kernel.test.ts` and `test/scenario.test.ts` must pass unchanged.
- By hand: play `examples/practice-game.ts` in Ghostty and Terminal.app. No live MUD.
