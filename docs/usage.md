# Using Skeria

Skeria keeps a connection to a game open in the background and records everything. You can close your terminal, come back later and pick up where you left off.

> **Not finished yet.** You can watch and read sessions, but not send commands. Skeria also does not reconnect: if the connection ends, stop the session and start it again.

## Build

You need macOS, Node.js, and [txiki.js](https://txikijs.org) 26.11.0 as `tjs`.

```sh
npm install
npm run build
```

The program is `dist/skeria`. It runs on its own, without Node.js or `tjs`.

## A first session

```sh
skeria start demo localhost 4000   # connect, in the background
skeria tail demo                   # watch; press Ctrl-C to stop watching
skeria status demo                 # is it connected and recording?
skeria stop demo                   # disconnect
skeria list                        # every saved session
skeria replay SESSION              # read one again, by its ID from the list
```

`demo` is a name you choose. Use up to 32 letters, digits, dots, dashes and underscores, starting with a letter or digit. Each running session needs its own name. You can reuse a name later, and each run is saved separately.

## Commands

| Command                | What it does                                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start NAME HOST PORT` | Connects in the background and returns once the session is running. Use `status` to see whether the game answered                                     |
| `serve NAME HOST PORT` | Does the same in the foreground, for use under a supervisor. Prints one line of JSON when it is running. Stops on Ctrl-C, or when its terminal closes |
| `stop NAME`            | Disconnects, saves the rest of the history and stops                                                                                                  |
| `status NAME`          | Shows the connection, the history and how many clients are attached                                                                                   |
| `tail NAME`            | Shows recent events, then follows the session live. You can run several at once, and pausing one affects nothing else                                 |
| `list`                 | Lists saved sessions, oldest first, and marks those that are running                                                                                  |
| `replay SESSION`       | Prints a saved session. This never sends anything to the game                                                                                         |
| `help`                 | Shows a summary                                                                                                                                       |

## Options

| Option          | Commands                                    | Meaning                                                                                                |
| --------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `--last N`      | `tail`                                      | Begin N events back. The default is 20                                                                 |
| `--after N`     | `tail`, `replay`                            | Begin after event N. `--after 0` begins at the start                                                   |
| `--json`        | `start`, `status`, `tail`, `list`, `replay` | Print one JSON object per line. For `tail` and `replay`, see the [client protocol](client-protocol.md) |
| `--history DIR` | `start`, `serve`, `list`, `replay`          | Keep or find history in another folder                                                                 |

## Reading the output

| Line         | Meaning                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------- |
| `> north`    | A command was sent                                                                                 |
| `> (hidden)` | A command was sent while the game had turned off echo, as for a password. Its text is not recorded |
| `-- …`       | A message from Skeria, such as a lost connection or missing events                                 |

Colors appear only in a terminal. Set `NO_COLOR` to turn them off.

## Files

Skeria follows the XDG layout. Only you can read these files.

| What              | Location                             | Variable that moves it                      |
| ----------------- | ------------------------------------ | ------------------------------------------- |
| History           | `~/.local/share/skeria/history/`     | `XDG_DATA_HOME`                             |
| Logs              | `~/.local/state/skeria/log/NAME.log` | `XDG_STATE_HOME`                            |
| Sockets and locks | `~/.local/state/skeria/run/`         | `XDG_RUNTIME_DIR`, or else `XDG_STATE_HOME` |

A variable must hold an absolute path, or it is ignored. Use the same values for every command, or the commands will not find each other.

Nothing is ever deleted automatically. To remove a saved session, delete its folder from the history while it is not running.

txiki.js also creates an empty `~/.tjs` folder. Set `TJS_HOME` to move it.

## When something goes wrong

- **`"demo" is not running`**: the name is wrong, the session has stopped, or the XDG variables differ from those used to start it.
- **`"demo" is already running`**: choose another name, or stop it first.
- **The game does not answer**: `skeria status demo` shows why the connection ended. The log has the details.
- **`history is not being saved`**: the disk is full or cannot be written. The session goes on and tries again every 5 seconds. Events are lost only if they no longer fit in memory, about 4 MB, before saving works again.

A command exits with 0 if it worked, 1 if it failed and 64 if it was typed wrongly.
