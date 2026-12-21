# Workplan: a configuration file for games, and the window size

Complete and archived · [Handoff](../../handoff.md) · [Decisions](../../decisions.md) · [Architecture](../../architecture.md) · [Usage](../../../docs/usage.md#the-configuration-file)

## Commits

| Increment | Commit |
| --- | --- |
| 0. Workplan | `718b1e1` (smol-toml), `094afdb` |
| 1. The configuration file | `df5c969` |
| 2. Playing by name | `6922702` |
| 3. Games on the start screen | `e54d446` |
| 4. The window size in the kernel | `585fe56` |
| 5. The TUI lends its size | `c497c1e` |
| 6. Documentation | `7e7e328` |

## Goal

A file where the user describes each game once: its name, host and port, and what the game is told about the window. With it, `ske play NAME` and `ske NAME` start a game that is not running, and the start screen offers each game. The size that the game is told becomes a setting per game. It is either a fixed size, or follows the client in control when that client chooses to lend its own.

## Where things stand

- Sessions are started with `ske start NAME HOST PORT`, or from the form on the start screen. Nothing remembers a game between sessions. Reconnecting (Ctrl-R) reuses the ended session's host and port.
- `Locations.config` is already `$XDG_CONFIG_HOME/skeria`, but nothing reads it.
- The kernel offers NAWS with `defaultDescription` in `src/telnet/description.ts`: 100 columns and 24 rows. `src/telnet/options/window-size.ts` sends the size once, when the game turns the option on, and never again. Neither client reports its size. Both let the terminal, or the TUI's own wrapping, deal with long lines.
- `smol-toml` 1.9.1 is a pinned dependency, approved by the user on 2026-12-20. Nothing uses it yet.

## Terms

- **Game:** an entry in the configuration file. Its name is also the name of its sessions.
- **Preset size:** the size that a game is told when nobody lends one.
- **Fixed:** the game is always told the preset size.
- **Follow:** the client in control may lend its size, and the game is told that size until control changes or the client withdraws it.
- **Lending:** a client asking for its own size to be the game's. A client that does not show the game's lines as they arrive, such as a script or an agent, does not lend.

## The file

`$XDG_CONFIG_HOME/skeria/config.toml`, which is `~/.config/skeria/config.toml` by default.

```toml
[defaults]
window = "100x24"        # columns by rows

[games.demo]
host = "localhost"
port = 4000

[games.mud]
host = "mud.example.com"
port = 23
window = "follow"        # the preset comes from [defaults]
```

- **`[games.NAME]`** has `host` and `port`, which are required, and `window`, which is optional. `NAME` follows the rules for a session's name: up to 32 letters, digits, dots, dashes and underscores. A name with a dot must be quoted in TOML, as in `[games."my.game"]`.
- **`window`** is `"follow"` or a size, `"COLSxROWS"`, each from 1 to 65535. A size means fixed. The floor for lent sizes does not apply to it.
- **`[defaults]`** holds `window` only, for now. A game's own `window` overrides it, and it overrides the built-in `"100x24"`. If `[defaults]` says `"follow"`, the preset is the built-in size.
- Under `"follow"`, the preset is the size from `[defaults]`, or the built-in one.
- **Unknown keys and tables are errors**, so that a typo is not silently ignored. Later settings, such as GMCP packages, the terminal type and limits on history, join `[defaults]` and the games one at a time. TUI settings would go in a `[tui]` table.
- **A missing file** means no games. It is not an error.
- **A file that cannot be read or parsed** is reported with its path, line and column, by the commands that need it. The others, such as `stop`, `list` and `replay`, never read it.

## Reading it

- **Only the command line reads the file.** The kernel never does. `ske start NAME` looks up the game, merges `[defaults]`, and launches the kernel with an explicit host, port and window setting. `ske serve` keeps taking everything as arguments, so it behaves the same under a supervisor with or without a file.
- **One file speaks to the TOML package:** `src/config/toml.ts`. It exports a parse function that returns plain values, and an error type with a line and a column. Nothing else imports `smol-toml`, and ESLint's `no-restricted-imports` enforces that. Replacing or vendoring the parser later touches only that file.
- **`src/config/games.ts`** checks the parsed values and merges them into `Game { name, host, port, window }`, where `window` is `{ follow: boolean, columns, rows }`. Every problem says which game and which key.
- **Reading the file** goes through the existing file abstractions, so the code stays free of txiki.js outside `src/runtime/`.
- **The file is read for each command,** so an edit takes effect at the next command. Nothing watches it.

## Playing by name

- **`ske start NAME`**, without a host and port, starts the game of that name. `ske start NAME HOST PORT` works as now, with or without a file, and uses the window setting of `[defaults]`, or the built-in one. `ske start` also takes `--size COLSxROWS` and `--follow`, which override the file, so that a script never needs one.
- **`ske play NAME`** joins the session if it is running. If not, and NAME is a game, it starts the game and then plays it. In the TUI, the screen shows `connecting to HOST:PORT · ctrl+c cancels` while it starts, as the start screen does. With `--plain`, it prints nothing until it is connected. Ctrl-C cancels and leaves nothing running. If NAME is neither running nor a game, the error says so.
- **`ske NAME`** does the same as `ske play NAME`. Commands come first: a game named `play`, `list` or any other command cannot be reached this way, and `ske play NAME` still works for it. Reading the file reports such a game once, with that hint, and the game stays usable.
- **Reconnecting** (Ctrl-R) reads the file again before it connects, so that an edit takes effect then. If NAME is a game, its host, port and window come from the file, and the connecting line names the new host and port. If it is not, because the session was started with an explicit host and port or the game has been removed, the ended session's host and port are used with the window of `[defaults]`. A file that cannot be read shows Failed, with the reason in the transcript, and Ctrl-R tries again once it is fixed. A running session never rereads the file.
- **Listing games** belongs to the start screen. `ske list` stays a list of sessions, running and saved, for scripts. A script names what it wants with `ske start NAME`, or with an explicit host, port and window.

## The start screen

Plain `ske` lists the running sessions, then the games that are not running, then the form for a new session. Enter on a game starts it and opens it, with the same progress, cancelling and errors as the form. A game that is running appears once, as a session. A broken file shows its error above the form, and the form still works.

## The window size

### In the kernel

- **`serve`** takes `--size COLSxROWS` for the preset and `--follow` for the policy. `start` passes them on. Without them, the kernel uses the built-in preset, fixed, as now.
- **NAWS.** When the game turns NAWS on, the kernel sends the size in effect. While it is on, the kernel sends each change, after waiting until the size has been still for 300 ms. A size that equals the one last sent is not sent again.
- **What is in effect:** under fixed, the preset. Under follow, the size lent by the client in control, if it has lent one, and otherwise the preset. When control ends, or the client in control withdraws its size, the preset applies again, after the same wait. A client that is given control and has lent a size before has it applied at once.
- **A floor of 40 columns and 10 rows** applies to lent sizes. A smaller one is raised to the floor, not ignored, so that a phone at 36 columns gets output laid out for 40. About 40 columns is the usual width of a phone's terminal in portrait, so the floor rarely applies. It is not a setting yet. A preset size in the file may be smaller, because the user chose it.
- **The event.** Each size sent to the game is recorded as a `window` event: `{ columns, rows, lent }`, where `lent` is true if a client lent it. It records the size after the floor, which is what the game was told. It is in the journal and in `ske replay --json`, but not among the kinds that `ske play` and `ske tail` show, as with GMCP.
- **`status`** gains `window: { columns, rows, follow, presetColumns, presetRows }`, so that a client can tell what the game was told and how it was set.
- **Replay never sends a size,** because only live requests reach the game.

### In the client protocol

- **`resize {columns, rows}`** lends a size. **`resize {}`** withdraws it. Any client may send it, at any time, without a grant. The kernel keeps each client's latest, and applies it only under follow and while that client has control.
- The reply is `resized`, with `applied` true if the size is now in effect or waiting to be sent, and false otherwise. An out-of-range size is `bad-request`.
- This is the only protocol change. `docs/client-protocol.md` is updated with it, in the same increment.

### In the TUI

- **Lending.** If `status` says follow, the TUI lends its size when it gains control and each time the terminal is resized, and withdraws it when it leaves. Under fixed, it never sends `resize`.
- **The mismatch.** When the screen is narrower than the width the game was told, the status line adds `game at 120 cols`, so that the player knows why tables break. It goes when the screen is wide enough again. The notice only describes; it never changes how output is wrapped.
- **While this TUI's own size waits to be sent,** during the kernel's 300 ms wait, the TUI holds the notice back, so that it does not flicker while the window is dragged. The `resized` reply says when the size is waiting.
- **No indicator when the game follows this screen.** That is the usual case, and the status line is busy enough. The `window` event and `ske status` say who set the size.
- **Games that ignore NAWS,** or read it only at login, cannot be helped. The kernel knows only what it told the game, so the notice can go while the game still formats for another width. `docs/usage.md` says so.
- **Wrapping** stays as it is. A view without wrapping, for tables on narrow screens, is left for later.

`ske play --plain` never lends a size. It lets the terminal wrap, as now.

## Increments

0. **Workplan.** This file, reviewed with the user.
1. **The configuration file.** `src/config/toml.ts`, the ESLint rule, `src/config/games.ts` with checking and merging, and `ske start NAME` from the file. Unit tests for every rule above, and packaged tests for starting a game by name, a missing file and a broken one. The rule is ESLint's `no-restricted-syntax`, matching imports, dynamic imports and re-exports of `smol-toml` in every file but `src/config/toml.ts`, because the existing `no-restricted-imports` rules would override each other. Problems read `PATH: line L, column C: reason` for syntax, and `PATH: games.NAME.KEY …` for the rest. A file over 1 MB, or not UTF-8, is refused. The window setting is checked here, but reaches the kernel only in Increment 4, with `--size` and `--follow` on `ske start`.
2. **Playing by name.** `ske play NAME` starting a game that is not running, in the TUI and with `--plain`, with cancelling. `ske NAME`, and the report of a game named like a command. Ctrl-R reading the file again. `reconnect()` moved to `src/cli/reconnect.ts`, so that plain play can use it to start a game and join one that another client started first. The TUI starts a game with `startSession()`, which begins in the Reconnecting state with no session: Ctrl-C there leaves, and a failure shows Failed, where Ctrl-R tries again. `src/cli/command-names.ts` lists the commands, and main's table is typed by it, so the two cannot drift apart. A game named like a command is reported on standard error by `start` and `play`, each time they read the file. `ske NAME` that is neither running nor a game is a usage error, exit 64. Found on the way: plain play seemed to ignore Ctrl-C in the pretend terminal, so its tests leave with Ctrl-D. Later it turned out that Ctrl-C ended the program, but also the pretend terminal's wrapper shell, which then could not note the exit code. The wrapper now outlives it, and a test covers Ctrl-C.
3. **Games on the start screen.** The list is in its own section, `Games`, between the running sessions and the form, and the selection moves through sessions, games and fields in that order. The section is hidden when there are no games and no problem. Enter on a game runs `ske start NAME`, which reads the file again, with `starting NAME, ctrl+c cancels`, then opens it. If another client starts it first, the start fails with "already running" and the list shows it as a session, as for the form.
4. **The window size in the kernel.** `--size` and `--follow`, NAWS changes with the wait, `resize` and `resized`, the `window` event, the window in `status`, and `docs/client-protocol.md`. The policy is `Window` in `src/session/window.ts`, which `Control` tells of each new holder. The Telnet protocol keeps the size and what it last told the game for each connection, sends the size each time NAWS is turned on, and reports each size it sends, which the session records with `lent`. `status.window` gives the size in effect even while NAWS is off, so it is what the game will be told when it asks. A client that leaves forgets its size. `ske start NAME HOST PORT` reads the file for `[defaults]` unless `--size` is given. A file that cannot be read then earns a warning on standard error, and the built-in window, because the form on the start screen must still work while the file is broken. `--follow` alone keeps the preset from the file. `ske start` always passes `--size`, and `--follow` when it applies, so `serve` needs no file. `docs/usage.md` gained the two options and a line on the window, ahead of Increment 6.
5. **The TUI lends its size.** Lending under follow, withdrawing, and the mismatch on the status line. The TUI lends its size as soon as it joins, before it asks for control, and again on each resize, whether or not it has control: the kernel keeps a watcher's size, so taking control applies it at once. It does not withdraw on leaving, because the kernel forgets a client's size when it disconnects. It subscribes to `window` events as well as the readable kinds, and they show nothing, but tell it the game's width. The notice is held back while this screen, in control, has lent a width the game has not been told yet, counting the floor. A game that has not asked for the size gets no `window` events, so the notice then waits for it. The floor and the largest size moved to `src/service/messages.ts`, because they are part of the protocol and the TUI may not import from `src/session/`. `src/tui/screen.ts` gained `resized`, which the terminal calls after Pi TUI has heard of a new size.
6. **Documentation.** `docs/usage.md` (the file, playing by name, the window), `architecture.md`, the decisions and the handoff.

Each is reviewed before the next begins, and left uncommitted for review unless the user says otherwise.

## Verification

- **Unit tests for the file:** each required key missing, wrong types, a port or size out of range, an unknown key or table, a bad name, a quoted name with a dot, `[defaults]` and its precedence, `"follow"` with and without a preset from `[defaults]`, a game named like a command, an empty file and a missing one. Syntax errors report a line and a column.
- **The parser boundary:** a test that only `src/config/toml.ts` imports `smol-toml`, besides the lint rule.
- **Packaged tests,** with `XDG_CONFIG_HOME` under the test's folder and the local practice game:
  - `ske start demo` from the file, and `ske start demo HOST PORT` overriding it.
  - `ske play demo` and `ske demo` starting the game, then joining it the second time without starting another. `--plain` the same. Ctrl-C while starting leaves no process behind.
  - A broken file: `ske play demo` reports the line, and `ske list` still works.
  - Ctrl-R after the file changes a game's port connects to the new port. After the game is removed from the file, Ctrl-R uses the ended session's host and port. With a broken file, it shows Failed and the reason, and works once the file is fixed.
  - The start screen lists a game that is not running, starts it with Enter, and lists it as a session afterwards.
- **NAWS,** with the practice game recording what it receives:
  - Fixed: the preset is sent once, and a TUI that resizes changes nothing.
  - Follow: the client in control lends 80x30, and the game receives it. A burst of resizes sends only the last, after the wait. A lent 30x5 is sent as 40x10. A watcher's size is kept but not sent. Taking control applies the new client's size. Leaving control restores the preset.
  - Each size sent appears as a `window` event in `ske replay --json`, and `status` reports it.
  - After the file changes the game's window from fixed to follow, Ctrl-R starts the new session with follow.
- **TUI:** the mismatch appears on a screen narrower than the game's width, and goes when it is resized wider. While its own lent size waits to be sent, the TUI shows no mismatch. A watcher narrower than the size lent by the client in control shows it.

## Decisions in this plan

1. The file is TOML, read with `smol-toml` 1.9.1, pinned. Only `src/config/toml.ts` uses its API.
2. Games are keyed by name: `[games.NAME]`, with `host` and `port` required and `window` optional.
3. `[defaults]` holds settings for every game, and a game's own settings override it. At first it holds only `window`.
4. Only the command line reads the file. The kernel is always given explicit settings.
5. The window is fixed by default. Under follow, the client in control may lend its size, and the preset applies when none is lent. A lent size is raised to at least 40 columns and 10 rows.
6. Lending is optional for every client. The kernel never assumes that a client shows the game's lines as they arrive.
7. The kernel never rewraps what the game sends. Each size the game is told is recorded as an event.
8. Commands take precedence over game names in `ske NAME`.
9. Reconnecting reads the file again before it connects. A running session never rereads it.
10. Configured games are listed on the start screen only. `ske list` stays about sessions, for scripts.

## Left for later

- **Rereading the file at once.** A way for the user to make running sessions take up an edit to the file immediately, rather than at the next start or Ctrl-R. Changing a running session's settings has consequences, such as a new NAWS size mid-session, and some settings may not be changeable at all. Consider it with the wider configuration work.
- **A view without wrapping** for tables on narrow screens.
- **The floor as a setting.**
