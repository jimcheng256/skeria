# Skeria handoff

Updated 2026-12-19

## Where things stand

The [first workplan](archive/first-release/workplan.md), stages 0 to 9, is complete and archived. A [second workplan](workplan.md), for limits on saved history and logs, has been planned. Stage 1, which adds sizes, the recording lock and `ske remove`, is complete. Stage 2, `ske prune`, is complete. Stage 3, log size and a full disk, is under way.

Read [AGENTS.md](../AGENTS.md), then the [overview](overview.md), the [architecture](architecture.md) and the [decisions](decisions.md). The [archive](archive/first-release/) explains how each part came about. Its notes describe each stage as it was then, so the current documents take precedence.

- Run `npm run check` before every handoff. `npm run measure` takes a few minutes and needs a quiet computer.
- The first workplan is merged into `main` and pushed.
- Connecting to a live game needs the user's approval each time. Scripts for particular games stay outside this repository.

## Possible next steps

Draft, for the user to review. Nothing here is approved.

1. **Real play.** The live tests covered only a login screen and a test page. Movement, prompts during play, and `Char` and `Room` messages from a real game are untested. Suggested first, because it is the most likely to show what the others need.
2. **A configuration file.** The GMCP packages, terminal type, window size and history limit can be changed only in code. Its place would be `$XDG_CONFIG_HOME/skeria`, and `src/kernel/serve.ts` is where it would supply a `ClientDescription`.
3. **Limits on saved history and logs.** Both grow without limit. The user chose to plan this first. See the [workplan](workplan.md).

Smaller items and ideas left over from the first workplan:

- Window size and wrapping, including clients of different widths
- A full terminal client, in which output does not interrupt typing. Pi TUI in a separate process was one candidate
- [Compressing saved history](history-compression.md), for which there is a draft design
- Tools that turn a saved session into plain text, ANSI text or HTML for reading later
- Richer observers, mappers and script hosts, one at a time
- A Telnet interface, so that traditional MUD clients can use a session
- Access from another computer, first by way of a remote terminal session
- Encodings other than UTF-8 and US-ASCII, each with its own filter
- The launch code that `probe/` still duplicates from stage 1
- The [txiki.js bug report](../etc/txiki-textdecoder-bug.md), which the user will edit and file
