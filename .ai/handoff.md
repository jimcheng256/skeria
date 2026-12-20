# Skeria handoff

Updated 2026-12-20

## Where things stand

Four workplans are complete and archived:

- [The first release](archive/first-release/workplan.md), stages 0 to 9.
- [Limits on saved history and logs](archive/history-limits/workplan.md): session sizes, `ske remove`, `ske prune`, a limit on logs, and tests on a disk that is really full.
- [A small built-in TUI](archive/built-in-tui/workplan.md): plain `ske` and `ske play` on the whole screen.
- [Older history in the TUI](archive/tui-history-backfill/workplan.md): manual paging, a 10,000-entry scrollback cap and two internal automatic modes. The default is manual loading.

A [spike](../notebooks/pi-tui-txiki/.ai/workplan.md) is finished, too. It asked whether a full terminal client could use Pi TUI on txiki.js. Its [report](../notebooks/pi-tui-txiki/.ai/stage-5-report.md) says yes, and recommends a separate program with an exact version of Pi TUI. Its code and notes stay in `notebooks/pi-tui-txiki/` and are no part of `ske`. The built-in TUI took over the parts that were needed.

The [reconnect and rejoin workplan](tui-reconnect.md) is implemented on the `tui-reconnect` branch, which is local and not yet merged into `main`. Increments 0 to 4 are committed, and Increment 5, the documentation, is the last. Once the user confirms that the workplan is finished, archive it under `archive/tui-reconnect/` with its commit hashes, and check them again after the merge. In the TUI, Ctrl-R connects again after a session ends, and rejoins one that is still running after the TUI loses its socket. Earlier sessions give way to older pages of the current one.

In Rex, the cursor looks two cells wide at the left edge, because Rex seems to fill its margin with the color of the nearest cell. That is not a fault of `ske`.

Read [AGENTS.md](../AGENTS.md), then the [overview](overview.md), the [architecture](architecture.md) and the [decisions](decisions.md). The [archive](archive/) explains how each part came about. Its notes describe each stage as it was then, so the current documents take precedence.

- Run `npm run check` before every handoff. `npm run measure` takes a few minutes and needs a quiet computer.
- Check `git status` and the current branch for what has not been merged or pushed.
- Connecting to a live game needs the user's approval each time. Scripts for particular games stay outside this repository.

## Possible next steps

Draft, for the user to review. Nothing here is approved.

1. **More for the TUI:** telling the game the size of the window.
2. **Real play.** The live tests covered only a login screen and a test page. Movement, prompts during play, and `Char` and `Room` messages from a real game are untested. Parked by the user for now. It is likely to show what the others need.
3. **A configuration file.** Parked by the user for now. It would also hold the user's own policy for removing sessions and rotating logs. The GMCP packages, terminal type, window size and history limit can be changed only in code. Its place would be `$XDG_CONFIG_HOME/skeria`, and `src/kernel/serve.ts` is where it would supply a `ClientDescription`.

Smaller items and ideas left over from the first workplan:

- The time that the kernel takes for colored lines: about 116 µs each with one client, against 41 µs for plain ones. 20,000 colored lines at once take over 4 s to appear in the TUI, and 3 s in a client that draws nothing. Profile the handling of escape sequences first
- Window size and wrapping, including clients of different widths
- Double, curly, dotted and dashed underlines in the TUI, which are drawn as single ones. Pi TUI does not understand their codes where it wraps a line, and can lose the color as well. `plainUnderlines` in `src/cli/render.ts` is the workaround. Wrapping the plain text ourselves and then styling each row would fix it. The user may not want this fixed
- [Compressing saved history](history-compression.md), for which there is a draft design
- Tools that turn a saved session into plain text, ANSI text or HTML for reading later
- Richer observers, mappers and script hosts, one at a time
- A Telnet interface, so that traditional MUD clients can use a session
- Access from another computer, first by way of a remote terminal session
- Encodings other than UTF-8 and US-ASCII, each with its own filter
- The launch code that `probe/` still duplicates from stage 1
- The [txiki.js bug report](../etc/txiki-textdecoder-bug.md), which the user will edit and file
