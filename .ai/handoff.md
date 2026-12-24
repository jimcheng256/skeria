# Skeria handoff

Updated 2026-12-23

## Where things stand

Fourteen workplans are complete and archived:

- [The first release](archive/first-release/workplan.md), stages 0 to 9.
- [Limits on saved history and logs](archive/history-limits/workplan.md): session sizes, `ske remove`, `ske prune`, a limit on logs, and tests on a disk that is really full.
- [A small built-in TUI](archive/built-in-tui/workplan.md): plain `ske` and `ske play` on the whole screen.
- [Older history in the TUI](archive/tui-history-backfill/workplan.md): manual paging, a 10,000-entry scrollback cap and two internal automatic modes. The default is manual loading.
- [Reconnect and rejoin in the TUI](archive/tui-reconnect/workplan.md): Ctrl-R connects again after a session ends, with a divider between sessions. One automatic attempt, or Ctrl-R, rejoins a session that is still running after the TUI loses its socket. Earlier sessions give way to older pages of the current one.
- [The configuration file, and the window size](archive/games-config-and-window-size/workplan.md): `config.toml` with games by name, `ske NAME` and `ske play NAME` that start a game, games on the start screen, and Ctrl-R reading the file again. The game is told a fixed size, or under follow, the size that the client in control lends, which the TUI does.
- [Client identity](archive/client-identity/workplan.md). Kernels number connections, record client origins and named departures, show the connected roster in status, and identify who took control.
- [The Telnet bridge](archive/telnet-bridge/workplan.md). `ske bridge NAME` lets traditional MUD clients play a running session at `127.0.0.1` port 7575, with the main view only. The user tried it by hand with a MUD client against the local practice game.
- [Numbers for clients that take part](archive/participant-numbers/workplan.md). Only a connection that identifies, subscribes, asks for control, commits, lends a size or disconnects gets a client number, so `ske status` and other questions use none up and are not listed. `hello` no longer has `client`.
- [Inspect saved sessions](archive/session-inspect/workplan.md). `ske inspect SESSION` summarizes saved history, storage, lines, protocol signals and workload. The usage guide shows how to follow report references into replay and use the findings to build external clients.
- [Client messaging demo](archive/messaging-demo/workplan.md). A Node example posts broadcasts and direct replies. The walkthrough and packaged test exercise plain play, the TUI, and the Telnet bridge against the practice game.
- [Annotations and input drafts](archive/annotations-and-input-drafts/workplan.md). Clients can annotate journal entries, fetch one event, filter by topic and advertise topics. The TUI shares its unsent input with clients that watch drafts, and Ctrl-Y accepts a suggestion into the input box. Three Node examples show these. Notifying publishers about subscriber demand is left for later.
- [Client commands](archive/client-commands/workplan.md). Clients offer commands that others call, and the TUI lists them in a slash menu, with completion of arguments.
- [Activities](archive/activities/workplan.md). A client shows what it is doing in a block that the TUI pins below the output, and `/stop` asks it to stop. A client that was called can borrow control from the TUI and give it back. The position pane of skeria-lostsouls is the first to use all this.

A [spike](../notebooks/pi-tui-txiki/.ai/workplan.md) is finished, too. It asked whether a full terminal client could use Pi TUI on txiki.js. Its [report](../notebooks/pi-tui-txiki/.ai/stage-5-report.md) says yes, and recommends a separate program with an exact version of Pi TUI. Its code and notes stay in `notebooks/pi-tui-txiki/` and are no part of `ske`. The built-in TUI took over the parts that were needed.

In Rex, the cursor looks two cells wide at the left edge, because Rex seems to fill its margin with the color of the nearest cell. That is not a fault of `ske`.

Read [AGENTS.md](../AGENTS.md), then the [overview](overview.md), the [architecture](architecture.md) and the [decisions](decisions.md). The [archive](archive/) explains how each part came about. Its notes describe each stage as it was then, so the current documents take precedence.

- Run `npm run check` before every handoff. `npm run measure` takes a few minutes and needs a quiet computer.
- Check `git status` and the current branch for what has not been merged or pushed.
- Connecting to a live game needs the user's approval each time. Scripts for particular games stay outside this repository.

## Possible next steps

Draft, for the user to review.

1. **Real play.** A [working note](real-play-findings.md) reads the saved history of one session of real play, 25.7 hours long, and suggests what follows from it. The connection and the recording held up, with no gaps or diagnostics. No prompt was ever marked, and the game sent no GMCP messages, so marked prompts and `Char` and `Room` messages from a real game remain untested. More real play is parked by the user for now.
2. **The wider configuration.** The [configuration workplan](archive/games-config-and-window-size/workplan.md) started `config.toml` with games and the window only. Later settings would join `[defaults]` and each game: the user's own policy for removing sessions and rotating logs, the GMCP packages (set aside by the user on 2026-12-23), the terminal type and the history limit, which can be changed only in code today. Only the command line reads the file, and the kernel is given explicit settings. It should also let a game name a Telnet port, which starts a [bridge](archive/telnet-bridge/workplan.md#left-for-later) that joins or starts the game's session; at its end, decide whether a bridge should outlive its session, and whether one bridge should serve every configured game. Consider, too, a way to make running sessions take up an edit to the file at once, rather than at the next start or Ctrl-R. Changing a running session's settings has consequences, and some may not be changeable, so it belongs here rather than in the first workplan.

Smaller items and ideas left over from the first workplan:

- The time that the kernel takes for colored lines: about 116 µs each with one client, against 41 µs for plain ones. 20,000 colored lines at once take over 4 s to appear in the TUI, and 3 s in a client that draws nothing. Profile the handling of escape sequences first
- A view without wrapping in the TUI, for tables on narrow screens, and the floor of 40 by 10 for lent sizes as a setting
- Double, curly, dotted and dashed underlines in the TUI, which are drawn as single ones. Pi TUI does not understand their codes where it wraps a line, and can lose the color as well. `plainUnderlines` in `src/cli/render.ts` is the workaround. Wrapping the plain text ourselves and then styling each row would fix it. The user may not want this fixed
- [Compressing saved history](history-compression.md), for which there is a draft design
- Tools that turn a saved session into plain text, ANSI text or HTML for reading later
- For client commands: general shared keys, `ske call` on the command line, an MCP adapter, and slash commands in plain play and the bridge
- A chat client that sends without control, such as with a pledge about its commands that the kernel can check. See [activities](archive/activities/workplan.md)
- Richer observers, mappers and script hosts, one at a time
- Access from another computer, first by way of a remote terminal session
- Encodings other than UTF-8 and US-ASCII, each with its own filter
- The [txiki.js bug report](../etc/txiki-textdecoder-bug.md), which the user will edit and file
