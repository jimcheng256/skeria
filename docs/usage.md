# Using Skeria

Skeria keeps a connection to a game open in the background and records everything. You can close your terminal, come back later and pick up where you left off.

A session lasts as long as its connection to the game. When that ends, for whatever reason, Skeria saves the history and the session is over. It does not reconnect: start a new session instead.

## Build

You need macOS, Node.js 26, and [txiki.js](https://txikijs.org) 26.11.0 as `tjs`.

```sh
npm install
npm run build
```

The program is `dist/ske`. It runs on its own, without Node.js or `tjs`.

## Install

```sh
npm run install:bin             # builds, then installs ~/.local/bin/ske
npm run install:bin -- ~/bin    # or into another folder
```

Run it again to update. If any `ske` is running, it lists the processes and installs nothing. Leave any `ske play` or `ske tail`, run `ske shutdown`, and try again.

## A first session

Run `ske` by itself to choose a running session or connect to a game. Or use the commands:

```sh
ske start demo localhost 4000   # connect, in the background
ske play demo                   # watch and type commands; Ctrl-C to leave
ske status demo                 # is it connected and recording?
ske stop demo                   # disconnect
ske list --all                  # every saved session, and its size
ske replay SESSION              # read one again, by its ID from the list
ske inspect SESSION             # summarize its saved history
ske remove SESSION              # delete one for good
```

`demo` is a name you choose. Use up to 32 letters, digits, dots, dashes and underscores, starting with a letter or digit. Each running session needs its own name, so starting a second one with the same name is refused and leaves the first alone. You can reuse a name later, and each run is saved separately.

## The configuration file

Describe each game once, in `~/.config/skeria/config.toml`, and then start it by its name alone:

```toml
[defaults]
window = "100x24"        # what every game is told, unless it says otherwise

[games.demo]
host = "localhost"
port = 4000

[games.wide]
host = "mud.example.org"
port = 7000
window = "follow"        # let the client in control lend its size
```

```sh
ske demo                 # play it, starting it if it is not running
ske play demo            # the same
ske start demo           # start it in the background
```

- **A game** is `[games.NAME]`, with the rules for a session's name. A name with a dot needs quotes, as in `[games."my.game"]`. `host` and `port` are required.
- **`window`** is optional: a size, `"COLSxROWS"`, which the game is always told, or `"follow"`. Under `"follow"`, the client in control may lend its own size, and the game is told each change; without one lent, it is told the size from `[defaults]`, or 100 by 24. See [the window size](#the-window-size).
- **`[defaults]`** holds `window` for every game. A game's own `window` comes first.
- **Anything else is an error,** so that a mistake is not ignored. The error names the line and column, or the setting.

`ske NAME` is `ske play NAME`, unless `NAME` is a command: a game called `list` is played with `ske play list`. `ske play NAME` joins `NAME` if it is running, and otherwise starts the game of that name. `ske start NAME HOST PORT` still works without a file, and takes the window from `[defaults]` if there is one. `--size` and `--follow` override the file.

Skeria reads the file only when it starts a session, including when Ctrl-R connects again. A running session keeps the settings it started with.

### Preview a developer workspace

From a Skeria checkout with dependencies installed, use Node 26 to try a layout on paper. The [workspace example](../examples/workspace-plan.ts) prints a JSON plan. It never runs the listed programs, contacts a session or opens a terminal. Ordinary `ske` commands ignore this file.

Put `workspaces.toml` beside `config.toml` in `~/.config/skeria` (or `$XDG_CONFIG_HOME/skeria`). Here `demo` refers to an existing game in `config.toml`. Replace the illustrative launcher and viewer paths with your own.

```toml
[profiles.dev]
game = "demo"
launcher = ["/Users/me/Development Tools/layout", "--tab", "Demo"]

[profiles.dev.clients]
observer = ["node", "/Users/me/tools/observe.ts"]
viewer = ["node", "/Users/me/tools/view.ts"]
```

```sh
node examples/workspace-plan.ts dev
node examples/workspace-plan.ts dev --running --reuse observer
```

The first preview assumes a fresh start. The second assumes the game and observer are still running and only the viewer needs to attach alongside the TUI. Repeat `--reuse` for other surviving clients. These are assumptions supplied by the caller. Both plans use `ske play demo`, which can start the game if it is absent. There is no separate start command.

Each array contains an executable on PATH or an absolute executable path, followed by literal arguments. The planner appends the game name as one argument. There is no shell expansion. Keep secrets out of the file because the plan prints every argument. Client names are unique within a profile. The roles `launcher` and `tui` are reserved.

A missing executable appears under `missing` in the plan and sets exit status 1. The preview skips executable checks for reused clients. It checks neither arguments such as script paths nor whether a running process belongs to the session. Invalid settings produce a diagnostic instead of a plan.

## Try it without a game

The practice game runs on your own computer. Any name and password will do.

```sh
node examples/practice-game.ts          # in one terminal
ske start demo 127.0.0.1 4000           # in another
ske play demo
```

The room observer is an example of a separate program that follows a session. It shows where you are and draws a map as you walk. Run it in a third terminal:

```sh
node examples/room-observer.ts ~/.local/state/skeria/run/demo.sock /tmp/demo-map.json
```

Stop it, walk on, and start it again: it catches up from where it was.

Type `client` in the practice game to see [what Skeria tells a game about itself](#what-the-game-is-told).

## Leaving and coming back

- **You close a client or its terminal.** The session goes on. Run `ske play demo` again.
- **The game disconnects.** The session is over and its history is saved. In `ske play`, press Ctrl-R to connect again: that starts a new session with the same name, host and port, below a divider in the same window. Otherwise, run `ske start` again for a new one. Nothing connects again by itself.
- **You leave the game alone for a while.** Once the game has shown that it speaks Telnet, Skeria sends it a silent Telnet command, NOP, every minute. This keeps routers from dropping a quiet connection, and shows sooner if it has failed. The game does not see it as input, so its own limit on idle players still applies.
- **`ske play` loses touch with a session that is still running**, without the game disconnecting. It tries once to rejoin by itself. If that fails, press Ctrl-R. Rejoining shows what you missed, and says what became of commands that were on their way. See [When the session ends](#when-the-session-ends).
- **Skeria crashes, or the computer restarts.** The connection to the game is lost, but not the history, except perhaps its last moments. `ske list --all` shows the session, and `ske replay` marks anything missing.

The history holds everything the game sent and everything you typed, with one exception: what you type while the game hides it, as for a password.

## What the game is told

Skeria announces what it supports as soon as it connects, and says the same whichever clients are connected:

- **Client and terminal:** `Skeria`, then `xterm-256color`, then `MTTS 269`, which means ANSI, 256 colors, true color and UTF-8.
- **Window size:** 100 columns by 24 rows, unless the file or `--size` says otherwise. A game may wrap its text to fit. See [the window size](#the-window-size).
- **GMCP:** its name and version, and that it wants the packages `Char` and `Room`. GMCP is data that some games send beside the text, for programs to read.
- **Character set:** UTF-8, or US-ASCII if the game does not have it. Commands with other characters are then refused.

## Commands

| Command                | What it does                                                                                                                                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)                 | Shows the running sessions and a form for a new one. See [playing](#playing). Without a terminal, it prints a summary of the commands                                                                                                                 |
| `start NAME HOST PORT` | Connects, then leaves the session running in the background. Fails if there is no answer within 10 seconds. Ctrl-C before that cancels it. Without a host and port, starts the game of that name in [the configuration file](#the-configuration-file) |
| `serve NAME HOST PORT` | Does the same in the foreground, for use under a supervisor. Prints one line of JSON when it is connected. Stops when the connection ends, on Ctrl-C, or when its terminal closes                                                                     |
| `stop NAME`            | Disconnects, saves the rest of the history and stops                                                                                                                                                                                                  |
| `shutdown`             | Stops every session. If there are any, it lists them and stops nothing, unless you add `--force`. Anyone watching or playing is told that the session has ended                                                                                       |
| `status NAME`          | Shows the connection, the history and each client taking part, by number, name if known, and whether it has control. `status` itself, and other commands that only ask, such as `list`, are not among them                                            |
| `play NAME`            | Plays a session on the whole screen, with its output above what you type. See [playing](#playing). If it is not running, starts the game of that name in the file. The session goes on when you leave                                                 |
| `NAME`                 | The same as `play NAME`, if `NAME` is not a command                                                                                                                                                                                                   |
| `send NAME TEXT`       | Sends one command. Quote it if it has spaces, and put `--` before it if it starts with `--`                                                                                                                                                           |
| `disconnect NAME`      | Disconnects from the game, which ends the session. The same as `stop`, but shows the result                                                                                                                                                           |
| `tail NAME`            | Shows recent events, then follows the session live. You can run several at once, and pausing one affects nothing else                                                                                                                                 |
| `bridge NAME`          | Lets MUD clients such as Mudlet or TinTin++ play a running session over Telnet, at `127.0.0.1` port 7575, until the session ends or you press Ctrl-C. See [the Telnet bridge](#the-telnet-bridge)                                                     |
| `list`                 | Lists current sessions. With `--all`, lists every saved session with its size, oldest first, and marks those still running. Sizes are in units of 1000, as in Finder                                                                                  |
| `replay SESSION`       | Prints a saved session. This never sends anything to the game                                                                                                                                                                                         |
| `inspect SESSION`      | Summarizes saved history, storage and output lines                                                                                                                                                                                                    |
| `remove SESSION...`    | Deletes saved sessions for good, without asking again. If any of them does not exist or is still being recorded, it deletes none                                                                                                                      |
| `prune`                | Lists the saved sessions chosen by `--older-than`, `--keep` or both. With `--delete`, deletes them for good. Never chooses one that is being recorded                                                                                                 |
| `version`              | Shows the version and the commit it was built from, such as `0.0.0 (2fc5a40)`. `-dirty` after the commit means that the source had uncommitted changes                                                                                                |
| `help`                 | Shows a summary                                                                                                                                                                                                                                       |

`SESSION` is an ID from `ske list --all`, which shows the last 8 characters of it. You can also give more of the end, or the full ID, which `ske start` and `--json` show. If what you give fits several sessions, the command lists them and does nothing.

## Options

| Option             | Commands                                                         | Meaning                                                                                                                         |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--all`            | `list`                                                           | List every saved session                                                                                                        |
| `--force`          | `shutdown`                                                       | Disconnect and stop connected sessions, too                                                                                     |
| `--take`           | `play`, `send`, `bridge`                                         | Take control from another client. With `bridge`, each MUD client takes control when it connects                                 |
| `--plain`          | `play`                                                           | Play line by line, without taking over the screen                                                                               |
| `--last N`         | `tail`, `play`, `bridge`                                         | Begin N events back. The default is 20, or 1000 for `play` on the whole screen. GMCP counts only with `--json`                  |
| `--after N`        | `tail`, `replay`                                                 | Begin after event N. `--after 0` begins at the start                                                                            |
| `--json`           | `start`, `status`, `tail`, `list`, `replay`                      | Print one JSON object per line. For `tail` and `replay`, see the [client protocol](client-protocol.md)                          |
| `--json`           | `inspect`                                                        | Print one versioned JSON report                                                                                                 |
| `--older-than AGE` | `prune`                                                          | Choose sessions that started longer ago than this                                                                               |
| `--keep SIZE`      | `prune`                                                          | Choose the oldest sessions, until the rest fit in this much space                                                               |
| `--delete`         | `prune`                                                          | Delete what would otherwise only be listed                                                                                      |
| `--history DIR`    | `start`, `serve`, `list`, `replay`, `inspect`, `remove`, `prune` | Keep or find history in another folder. `list` also needs `--all`                                                               |
| `--size COLSxROWS` | `start`, `serve`                                                 | The window size to tell the game, such as `80x24`, instead of the one in the configuration file or `100x24`                     |
| `--follow`         | `start`, `serve`                                                 | Let the client in control lend its window size. Without one lent, the game is told the size from `--size`, the file or `100x24` |

`AGE` is in hours, days or weeks, such as `12h`, `90d` or `8w`. `SIZE` needs a unit, too, such as `500M` or `1.5G`. With both options, `prune` first chooses by age, and then by size if the rest do not fit.

Clients that play, follow output, send a command or request a disconnect identify themselves using their `ske` command name. Client numbers distinguish connections with the same name. A client gets its number when it first takes part, by following the session, taking control or sending, so `status`, `list` and `stop` use none up. When a player loses control in a takeover, play shows the new holder’s name or, for an unnamed client, its number. Use `ske replay --json` to see client arrivals, renames and departures.

### Inspect a session

Run `ske inspect SESSION` to see which sequence numbers are covered, any gaps the history reader reports, event counts and sizes, and how output lines are distributed by length, ending and styling. A long line or gap can be located in `ske replay --json` by sequence number. The report lists up to ten of each, with gap totals including any ranges beyond the examples. Line lengths count Unicode code points.

Inspect reads the files even while a session is running. The sequence bounds cover the events and gaps observed during that read. A partial final record can be a write in progress. Without a recorded close, the session can still be running or its end can be missing. Stored bytes are measured separately and can include writes that occurred during the scan. Serialized event bytes count UTF-8 JSON without record separators or file headers. Span and control byte counts cover the serialized arrays.

Use `--json` for a single object with report version `v`, full session ID, plus `coverage`, `storage`, `lines`, `telnet`, `gmcp`, `clients`, `commands` and `workload`. The report uses `null` for empty sequence bounds and for the open-ended length bucket. Unknown event kinds, line endings and control meanings are counted under `other`.

The Telnet section shows observed option transitions, character sets and window reports. GMCP counts are by exact package and direction, with a sequence reference for the first message and byte totals for recorded payloads. An enabled option and received traffic are separate observations. Each package, client and option inventory retains the first 128 distinct entries and reports omitted event counts. Package names longer than 256 UTF-16 code units contribute to the GMCP direction total and the omitted inventory count. Transition, charset and window examples keep the first ten of each.

The input section counts queued text commands, ECHO omissions and recorded write failures for text or GMCP. Up to ten sequence pairs illustrate when the first line after an input in the same connection generation has an earlier timestamp. The comparison resets across gaps. This can help find unmarked prompts in replay. Other partial lines and wall-clock jumps can show the same ordering.

Workload peaks use one-second UTC buckets and recorded line timestamps. Lines dated in an earlier second than the current bucket are skipped and counted, so the report can aggregate in one pass with bounded memory. Lines with invalid timestamps are counted separately. The peak by line count and the peak by UTF-8 text bytes each include the first sequence in the bucket.

#### Find data for an external client

Start with the [local practice game](#try-it-without-a-game) or a saved session from the game your client will support. Check the report's gap counts before deciding how much the sample covers.

- **Structured observer.** In the practice game, the report can show received `Room.Info` messages. If the first one is at sequence 42, run `ske replay SESSION --json --after 41 | head -n 8` and look for `event.seq` 42. The GMCP `data` field is a string, so decode its JSON separately if the package uses JSON. For live use, subscribe with `kinds: ["gmcp"]` and select received messages with the exact package name. The [room observer example](../examples/room-observer.ts) shows how to keep a replay cursor. A game with no received GMCP in the sample may still send it under other conditions.
- **Text or prompt observer.** Check line endings first. A `ga` or `eor` ending supplies a recorded prompt boundary. For a session with newline endings and an earlier-line example such as input 90 and line 91, run `ske replay SESSION --json --after 89 | head -n 8` to see both entries and their neighbors. Use such examples to test a game-specific pattern in your client project. Use a local fixture that sends a partial line in multiple writes to test the live `tail` revisions. If the client chooses to mark a recognized prompt, send `commit` with the current tail's generation and revision. On `stale-tail`, evaluate the latest tail again. [Client protocol](client-protocol.md)

A subscription can rebuild state from replayed events. If it encounters a gap, mark the affected state incomplete until the game sends fresh information. Wait for the `live` marker before taking actions. For a text observer that uses tails, include `line` in the subscription kinds.

#### Shape a synthetic workload

Use the length and span-count buckets to choose a mix of empty, short and long styled lines. Use the peak line count and peak text-byte count to make separate bursts if they occurred in different seconds. For example, a report with a peak of 120 lines in one second and a separate peak of 32 KiB of text in one second suggests two fixture cases. Generate original text, vary Unicode and styling according to the line metrics, and pace the fixture sends yourself. The report describes the journal's workload, so benchmark kernel processing and client rendering with independent timing.

## Playing

### Starting from ske

`ske` without a command lists the running sessions, then the games in [the configuration file](#the-configuration-file) that are not running, with a form for a new one below. Select with Up and Down or Tab. Enter opens a session, starts a game, goes to the next field, or connects from the last one. If that fails, the form says why and keeps what you typed. Ctrl-C cancels while it is connecting, and otherwise leaves.

A session that you start here runs in the background, just as with `ske start`. It does not depend on the window that you started it from: leave or close that, and come back with `ske` or `ske play NAME`.

### On the whole screen

`ske play` shows the game's output above a line about the session and the place where you type. Output that arrives never disturbs what you are typing.

| Key                                   | What it does                                                            |
| ------------------------------------- | ----------------------------------------------------------------------- |
| Enter                                 | Sends what you typed. Several pasted lines are sent as several commands |
| Up and Down                           | Go through the commands that you sent before                            |
| Page Up, Page Down or the mouse wheel | Scroll                                                                  |
| Ctrl-Home and Ctrl-End                | Go to the oldest output that is loaded, and back to the newest          |
| Ctrl-Shift-F                          | Searches the output. See [below](#searching-the-output)                 |
| Ctrl-Shift-O                          | Load one page of older output in the current session                    |
| `/`                                   | Lists the [slash commands](#slash-commands)                             |
| Ctrl-T                                | Takes control from another client, or gives it back                     |
| Ctrl-R                                | After the session has ended or been lost, connects again                |
| Ctrl-C                                | Clears what you typed. If there is nothing, leaves                      |
| Ctrl-D                                | Leaves, if you have typed nothing                                       |

If you do not have control, Enter sends nothing and keeps what you typed. When the session ends, its output stays until you leave or connect again. Selecting text with the mouse copies it, if your terminal allows programs to do that. Terminal.app does not. A double click selects a word, and a triple click a line.

Press Ctrl-Shift-O once for each page of older history. While you are scrolled back, the same line stays at the top as the page is inserted. If you are following new output, the view stays at the end. The TUI keeps up to 10,000 transcript entries. At capacity, new output replaces the oldest entries. Earlier sessions in the same window make way for older pages of the current one, oldest first, and the line about the session says `earlier sessions trimmed`. Loading stops at the start of the current session, or when it alone fills the 10,000 entries. The saved session is still available through `ske replay`.

#### Slash commands

A line that begins with `/` is a command for `ske play` or for another client of the session, never for the game. Type `/` to list them, and go on typing to narrow the list. Up and Down select, Tab completes the name, Enter runs it, and Escape closes the list.

| Command      | What it does                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `/help`      | Lists all the commands                                                                                                         |
| `/control`   | Takes control from another client, or gives it back, like Ctrl-T                                                               |
| `/stop`      | Stops a command or an [activity](#what-clients-are-doing) that is still running. If there are several, add a part of the title |
| `/reconnect` | Connects again after the session has ended or been lost, like Ctrl-R                                                           |
| `/quit`      | Leaves. The session goes on                                                                                                    |

For some commands, a second list shows how an argument can go on while you type it. Enter runs the command with the selected one, and Tab only fills it in. Press Escape first to run it with exactly what you typed.

Other clients can [offer more](client-protocol.md#offering-and-calling-commands), which are in the list while those clients are connected. Capital letters stand for what to type after the name, and square brackets for what can be left out. The answer appears in the output, dimmed and after `--`. The session's history keeps each of these calls and its answer, but not the commands in the table. None of them needs control.

If two clients offer the same name, or one uses a name from the table, add the client's number, such as `/route@7`. The list shows it.

To send the game a line that begins with a slash, type a backslash before it: `\/who` sends `/who`. Several lines at once always go to the game as they are, and so does what you type while the game hides it.

#### What clients are doing

While another client does something that takes time, such as guiding you along a route, up to four rows above the line about the session show it:

```text
▌ Route to the market                                 mapper
▌ 23 of 37 steps · From the harbor
▌ Next: go north
```

The color of the bar shows how it goes. So does a mark before the title, for terminals without color:

| Bar    | Mark | State       | Meaning                                                     |
| ------ | ---- | ----------- | ----------------------------------------------------------- |
| Cyan   | none | `running`   | It goes on by itself, or as you play                        |
| Yellow | `?`  | `waiting`   | It waits for the game, or for something that you have to do |
| Gray   | `‖`  | `paused`    | It goes on only when you say so                             |
| Red    | `!`  | `attention` | Something is wrong. The last row says what                  |

These are colors of your terminal's own palette, so its theme decides how they look. If several activities run, the one whose state changed last is shown in full. A window of fewer than 16 rows has one row for all of them.

`/stop` asks the client to stop, which it does in its own way. If it has not after 5 seconds, the line about the session says so. Taking control keeps it from sending anything to the game.

Some commands of other clients send to the game by themselves, and borrow control from you for that. The line about the session then says `mapper has control for now, ctrl+t stops it`. You get control back as soon as the client is done. The first Ctrl-T asks it to stop, which gives it time to do that well. The line then says `mapper is stopping, ctrl+t takes control now`, and a second Ctrl-T does. The first applies only if the client shows its work above that line.

When an activity ends, a line such as `-- Route to the market: arrived` can stay in the output. [Clients](client-protocol.md) decide what they show.

The [walking example](../examples/drive-client.ts) requires a kernel that advertises conditional acquisition. It borrows only the grant you held when you invoked the command. If control changes before acquisition, the walk fails. Issue a fresh command if you still want to walk. Older providers may still use unconditional takeover.

#### When the session ends

The line about the session says what happened, and which keys work:

| Line                                        | What happened, and what Ctrl-R does                                                                                                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session ended · ctrl+r connects again`     | The connection to the game ended, or someone stopped the session. Ctrl-R reads the file again, and starts a new session of the game with that name. If there is none, it uses the same host and port |
| `lost the session · ctrl+r tries to rejoin` | `ske play` lost touch with the session, which may still be running. Ctrl-R rejoins it if it is still connected to the game. Otherwise it starts a new session                                        |
| `connecting to HOST:PORT · ctrl+c cancels`  | A new session is starting. Ctrl-C cancels it, and leaves nothing running                                                                                                                             |
| `rejoining · ctrl+c cancels`                | `ske play` is rejoining the session                                                                                                                                                                  |
| `no connection · ctrl+r tries again`        | A new session could not start. The output says why. Ctrl-R tries again                                                                                                                               |

If the file cannot be read, Ctrl-R shows `no connection`, and the output says what is wrong with it. Fix it, and press Ctrl-R again.

A new session begins below a full-width divider, `new session · HH:MM`, and the output of the earlier ones stays above it. If another client has already started a new session with that name, Ctrl-R joins it instead of starting another. Older pages of the new session go below the divider, never among an earlier session's output.

Rejoining adds `-- rejoined`, then the output that you missed, each line once. After a long absence, it shows only as many events as fit in the 10,000 entries, and says how many it left out: `ske replay` has those. Commands that were on their way are settled by what the session recorded, and a line sums them up, such as `-- commands while the session was lost: 1 sent, 1 not sent`. Those that were not sent go back where you type, before anything typed since, unless the game was hiding them. Those that may or may not have been sent are counted as such. Skeria never sends a command twice, so look at the game before you repeat one.

#### Searching the output

Ctrl-Shift-F opens a search box, and closes it again. The output moves to what you are looking for as you type. What you had typed to the game stays where it was.

| Key                         | What it does                                                             |
| --------------------------- | ------------------------------------------------------------------------ |
| Enter or Ctrl-G             | Goes to the next match                                                   |
| Shift-Enter or Ctrl-Shift-G | Goes to the previous match                                               |
| Escape                      | Closes the search and stays there. Ctrl-End returns to the newest output |

Search covers the retained output, including pages loaded with Ctrl-Shift-O. The initial view loads the last 1,000 matching events by default, or as many as `--last` says. Ctrl-C still belongs to what you typed to the game, so it leaves `ske` if that is empty.

Your terminal must be able to tell Ctrl-Shift-F from Ctrl-F. Terminal.app cannot, and some terminals use Ctrl-Shift-F for a search of their own.

#### Editing what you type

These work as in many shells. Alt is the Option key, which some terminals send only if you turn that on in their settings.

| Key                                                                  | What it does                                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Left and Right, or Ctrl-B and Ctrl-F                                 | Move by one character                                                                                                        |
| Alt-Left and Alt-Right, Ctrl-Left and Ctrl-Right, or Alt-B and Alt-F | Move by one word                                                                                                             |
| Home and End, or Ctrl-A and Ctrl-E                                   | Go to the start or the end of the line                                                                                       |
| Ctrl-] or Ctrl-Alt-], then a character                               | Goes to the next or the previous place with that character                                                                   |
| Backspace and Delete                                                 | Delete one character. Ctrl-D also deletes the next one, if you have typed something                                          |
| Ctrl-W or Alt-Backspace                                              | Deletes the word before the cursor                                                                                           |
| Alt-D or Alt-Delete                                                  | Deletes the word after the cursor                                                                                            |
| Ctrl-U and Ctrl-K                                                    | Delete to the start or the end of the line                                                                                   |
| Ctrl-Y                                                               | Puts back what one of the keys for words and lines deleted. Alt-Y right after it goes on to what was deleted before that     |
| Tab                                                                  | With an empty input, takes over a suggestion from another client, without sending it. In a list, fills in the selected entry |
| Ctrl-- (Ctrl and the minus key)                                      | Undoes the last change                                                                                                       |
| Shift-Enter or Ctrl-J                                                | Starts another line. Enter then sends each line as a command                                                                 |

While the game hides what you type, only Backspace and Ctrl-U edit it. Ctrl-U clears all of it.

#### Without the whole screen

With `--plain`, `play` instead prints the output line by line and sends each line you type, so output can arrive in the middle of what you are typing. Ctrl-C or Ctrl-D leaves. It leaves, too, when the session ends or is lost, and neither connects again nor rejoins. It does the same when its input or output is not a terminal, as in a script, and when `TERM` is `dumb`.

## The window size

Each game is told a size of window, which it may use to wrap its text and lay out tables. The size is fixed at 100 columns by 24 rows, unless the file or `--size` gives another one.

Under `"follow"` or `--follow`, the client in control lends its size instead: `ske play` on the whole screen lends its own, and the game is told each change once the window has been still for a moment. A size smaller than 40 columns by 10 rows is raised to that. When you leave or another client takes control, the game is told the other client's size, or the fixed one. `ske play --plain`, `ske send` and other programs lend nothing.

When your screen is narrower than the game was told, the line about the session says so, as in `game at 100 cols`, because the game's tables may then break across lines. This happens under a fixed size, while another client has control, or below 40 columns. Skeria never rewraps what the game sends.

A game may ignore the size, or read it only once, when you log in. Skeria cannot tell, and knows only what it told the game. Each size it told is saved, and `ske replay --json` shows it as a `window` event.

## Who can send

Any number of clients can watch, but only one at a time has control and can send. `play` asks for control when it starts, and `send` takes it just long enough for one command. If another client has it, add `--take`. The other client does not need to agree, and whatever it still had waiting is not sent.

While the game hides what you type, as for a password, `play` shows only dots, or nothing with `--plain`.

## Client messages

A program connected to the [client protocol](client-protocol.md) can post a message to a connected client number or broadcast it to the other clients. Plain play, the TUI, and bridged Telnet connections show eligible messages as notices such as `-- mapper (#2) [map]: Ready.`. Posting uses the local client protocol, and text typed in play or Telnet remains game input. The session history records the message with its sender, recipient, topic, and any reply reference.

### Try the messaging example

Start the [local practice game](#try-it-without-a-game) and the `demo` session. Keep `ske play demo` open and run `ske play --plain demo` in a second window. To watch through Telnet too, run `ske bridge demo` and connect a Telnet client to `127.0.0.1:7575`. Use separate terminals for the two [example clients](../examples/message-client.ts):

```sh
node examples/message-client.ts ~/.local/state/skeria/run/demo.sock Alice
node examples/message-client.ts ~/.local/state/skeria/run/demo.sock Bob
```

Use the socket path for your installation if it differs. Wait for both examples to print `Live. Commands:`.

1. In Alice's terminal, type `broadcast demo Ready.`. Alice prints `Posted #N`, with the assigned sequence number in place of `N`. Bob shows the broadcast with Alice's client number and the same sequence number. Plain play, the TUI, and Telnet display the notice.
2. In Bob's terminal, type `reply CLIENT SEQ demo Thanks.`, using Alice's client number for `CLIENT` and the broadcast sequence for `SEQ`. Alice shows the reply, including its reference to the broadcast. The game viewers receive no live notice for this reply to Alice.
3. Run `ske status demo` to find the number of a connected viewer. In Alice's terminal, type `direct CLIENT demo Hello.`, replacing `CLIENT` with that number. The addressed viewer displays the notice.

The example uses a single word for the topic. It labels up to five eligible messages from catch-up as `Replay` before going live. Type `quit` to close an example client. To inspect the saved events, take the session ID from `ske status demo --json` and run `ske replay SESSION --json`. The `message` events include `client`, `to`, and any `replyTo` reference.

### Annotate a journal line

With the practice session running, use `ske tail demo --json` to find the `seq` of a finished line. In the commands below, replace `SEQ` with that number and use your session's socket path.

```sh
node examples/annotation-client.ts ~/.local/state/skeria/run/demo.sock
node examples/annotation-client.ts ~/.local/state/skeria/run/demo.sock SEQ line.label '"welcome"'
```

Run the first command in its own terminal. It prints the annotation's sequence and the sequence of the line it labels. Restart it to see the same annotation marked `Replay`. Use `get-event` to fetch the original line directly. Set `seq` below to the target sequence printed by the example:

```sh
(echo '{"v":1,"id":"target","op":"get-event","seq":42}'; sleep 1) |
  nc -U ~/.local/state/skeria/run/demo.sock
```

### Try topic filters and publisher hints

Use the running practice session and a finished line's sequence number, as in [the annotation example](#annotate-a-journal-line). Replace `SEQ` below with that sequence. The publisher prints its client number. Replace `CLIENT` with that number in a separate terminal:

```sh
node examples/topic-client.ts ~/.local/state/skeria/run/demo.sock publish SEQ
node examples/topic-client.ts ~/.local/state/skeria/run/demo.sock watch CLIENT
```

Once the watcher says `Live.`, type `post` in the publisher. The watcher uses the advertised `map` prefix and shows a `map.room` annotation and an undeclared `map.exit` message. The unrelated topics are filtered out. Type `withdraw` and check `ske status demo --json` to see that the hints are gone. Type `post` again to see that the active subscription still works. To receive every topic, omit `topics` when sending a [subscription or history request](client-protocol.md#filtering-by-topic).

### Refresh a disposable view

With the practice session running, start these two examples in separate terminals. Either may start first.

```sh
node examples/view-publisher.ts ~/.local/state/skeria/run/demo.sock
node examples/view-client.ts ~/.local/state/skeria/run/demo.sock
```

The publisher owns a counter starting at zero. Type `next` there to increment and broadcast it. Type `quiet` to increment without broadcasting. The reader discovers the first publisher advertising a `demo.snapshot.INSTANCE` topic and periodically asks it for a fresh value. An unchanged reply prints `Confirmed`. To simulate a lost request, type `drop` at the publisher. The reader retries after a timeout. Type `quit` and restart the publisher to see the reader accept a new instance at zero.

The reader rechecks every five seconds by default. An optional second argument sets the interval in milliseconds from 100 to 60000. It reconnects to the same socket path after a disconnect. Stop it with Ctrl-C. Both examples require directed and broadcast ephemeral support. They send no game input and keep snapshots out of history.

The reader starts in `Initializing`. A matching refresh confirms `Current`. If no refresh confirms the view within the configured interval plus one second, it reports `Stale`. A missing publisher or lost connection gives `Unavailable`. Broadcasts can change the displayed value but cannot renew that deadline. A backlog may contain old snapshots.

The reader draws at most one snapshot per 50 ms, keeping the newest accepted one. An unchanged refresh confirms freshness without redrawing the data. Status and diagnostic lines can still appear between draws.

#### Request independent grids

Leave the publisher running. Start two readers in separate terminals with an interval in milliseconds followed by width and height.

```sh
node examples/view-client.ts ~/.local/state/skeria/run/demo.sock 5000 40 40
node examples/view-client.ts ~/.local/state/skeria/run/demo.sock 5000 50 50
```

Type `resize 60 24` in the first reader. Each dimension accepts 1–128 cells. Type `next` in the publisher. Both readers request a grid for the new revision, each at its own size. Type `quit` in a grid reader to detach. The publisher builds rows only when requested. Type `stats` there to see the count.

To simulate a delayed response, type `hold` in the publisher to set aside the next grid reply. Resize a reader again and type `release` in the publisher. A reply to an obsolete request cannot replace the new view. The hold applies to the next grid request from any reader, including a periodic refresh.

### Try input draft suggestions

Start the practice game and `demo` session, then start the watcher before opening the TUI:

```sh
node examples/input-draft-client.ts ~/.local/state/skeria/run/demo.sock watcher
ske play demo
```

Run these in separate terminals. Log in to the practice game and type `look` in the TUI without submitting it. The watcher shows the editor's client number and revision. Drafts are shared with other opted-in clients when one is already watching at attachment time. The watcher sees withdrawals on submit or clear and receives no text while the game hides input.

1. In the watcher, type `suggest CLIENT look north`, replacing `CLIENT` with the TUI's number. The TUI shows the extra text in dim type. Press Ctrl+Y to apply it. If your input is empty, Tab does the same. The watcher prints the suggestion token and the applied revision.
2. Try `suggest CLIENT examine fountain` for a full replacement. The TUI keeps your draft visible and shows the replacement above it. Ctrl+Y applies the replacement. Without an eligible preview, Ctrl+Y keeps its editor yank behavior.
3. Change the draft, then try `suggest-at CLIENT REVISION look` with an older revision. The new typing stays in place. Press Enter when you want to send the text actually in the input box.

Drafts and suggestions are live IPC messages. The game and the journal see the command when you submit it. Type `quit` to close the example.

## The Telnet bridge

`ske bridge NAME` lets a traditional MUD client play a session that is already running, alongside `ske play` and any other client. Start the session first, then the bridge, and point the client at `127.0.0.1`, port 7575:

```sh
ske start demo                 # or ske play demo
ske bridge demo                # in another terminal
```

The bridge listens only on `127.0.0.1`, so no other computer can connect, and always on port 7575. The port cannot be changed yet, so one session at a time can be bridged. If another program has the port, the bridge says so and stops.

Each MUD client that connects is a client of the session like any other. `ske status` lists it by its address, such as `telnet 127.0.0.1:52344`, and the history records what it sends.

- **It sees the game's output** as the game sent it, colors included, starting with the last 20 events, or as many as `--last` says. A line of its own marks where those end. Prompts are marked with EOR for a client that agrees to it, and with GA for others.
- **It sends what you type,** a line at a time, when it has control. It asks for control when it connects, unless another client has it. With `--take`, it takes control. A line typed without control is not sent, and the client is told who has control.
- **It hides what you type** while the game does, as for a password.
- **It lends its window size,** if the client reports one and the session follows the client in control. See [the window size](#the-window-size).
- **Notices** begin with `--`, as in `ske play --plain`. They include control changes, command refusals, client messages, and the end of the session.

The bridge displays game output and notices and lets you type game commands. It does not pass on GMCP, so mappers and other features of the client that need it do not work. Its output is always UTF-8. A client that decodes another character set by default, as Mudlet does with ISO-8859-1, must be set to UTF-8 by hand.

When the session ends, the bridge tells each MUD client, hangs up and exits. Ctrl-C stops the bridge alone: each MUD client is told and disconnected, and the session goes on.

## Reading the output

| Line         | Meaning                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------- |
| `> north`    | A command was sent                                                                                 |
| `> (hidden)` | A command was sent while the game had turned off echo, as for a password. Its text is not recorded |
| `-- …`       | A message from Skeria, such as a lost connection or missing events                                 |

Colors appear only in a terminal. Set `NO_COLOR` to turn off those of the game.

## Files

Skeria follows the XDG layout. Only you can read these files.

| What              | Location                             | Variable that moves it                      |
| ----------------- | ------------------------------------ | ------------------------------------------- |
| Games             | `~/.config/skeria/config.toml`       | `XDG_CONFIG_HOME`                           |
| History           | `~/.local/share/skeria/history/`     | `XDG_DATA_HOME`                             |
| Logs              | `~/.local/state/skeria/log/NAME.log` | `XDG_STATE_HOME`                            |
| Sockets and locks | `~/.local/state/skeria/run/`         | `XDG_RUNTIME_DIR`, or else `XDG_STATE_HOME` |

A variable must hold an absolute path, or it is ignored. Use the same values for every command, or the commands will not find each other. Skeria uses a `skeria` folder inside each one. With `XDG_RUNTIME_DIR`, the sockets are directly in it, as in `$XDG_RUNTIME_DIR/skeria/demo.sock`.

A log over 1 MB is renamed to `NAME.log.old` at the next start, replacing the one before. Logs are only for finding problems with Skeria and hold none of your play.

Saved sessions are never deleted automatically. To delete a saved session, use `ske remove` with its ID from `ske list --all`. It refuses while the session is being recorded. To delete many, see what `ske prune` would choose, then add `--delete`:

```sh
ske prune --older-than 90d              # those that started more than 90 days ago
ske prune --keep 1G                     # the oldest, until the rest fit in 1 GB
ske prune --keep 1G --delete            # delete them
```

txiki.js also creates an empty `~/.tjs` folder. Set `TJS_HOME` to move it.

## When something goes wrong

- **`"demo" is not running`**: the name is wrong, the session has stopped, or the XDG variables differ from those used to start it.
- **`"demo" is already running`**: join it with `ske play demo`, choose another name, or stop it first. After Ctrl-R, it means that the earlier session kept the name for longer than 3 seconds, perhaps because it is stopped. Press Ctrl-R again later.
- **`ske play` says `lost the session` again and again**: the session may be stuck. `ske status demo` shows whether it answers, and `ske stop demo` ends it.
- **`no connection to …`**: the game did not answer. The message says why.
- **A session has gone from the list**: its connection ended. `ske list --all` gives its ID, and `ske replay` shows the reason at the end.
- **`it is being recorded or removed`**: the session is still running, so stop it first. Otherwise, another `ske remove` is deleting it.
- **`another client has control`**: leave the other client, add `--take`, or press Ctrl-T in `ske play`.
- **`port 7575 is in use by another program`**: another bridge, or a program such as knit, is listening on the bridge's port. Stop it, then start the bridge again.
- **A MUD client shows odd characters instead of accented letters or symbols**: set its character set or encoding to UTF-8.
- **`that command may not have been sent`**: the connection ended while it was being sent. Skeria never sends a command twice, so look at the game before you repeat it.
- **`history is not being saved`**: the disk is full or cannot be written. The session goes on and tries again every 5 seconds. Events are lost only if they no longer fit in memory, about 4 MB, before saving works again, or if the session ends first. `ske stop` says how many were lost at the end.
- **`the saved history ends here, before the session did`**: the session is still running, or its end was lost because Skeria crashed or the disk was full.

A command exits with 0 if it worked, 1 if it failed and 64 if it was typed wrongly.
