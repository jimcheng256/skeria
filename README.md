# Skeria

Skeria is a session kernel for MUDs: a background process that owns the connection to a game and shares it with other programs on your computer. Think of it as the core of a MUD client with everything else taken out. The interface, mapper, triggers and scripts are separate programs, and each can be stopped, debugged or replaced while the game stays connected.

Each session is its own small process. It handles Telnet, keeps a history, and serves the game's output to local downstream clients as JSON lines over a Unix socket. One client at a time can send upstream commands. Any number can watch, or catch up from any point in the history.

Skeria's program, `ske`, also provides a lightweight terminal client, so you can play without writing anything. It's an ordinary client that connects to the session kernel from a process of its own: close it, and the session goes on. If it loses touch with a running session, it rejoins it without repeating or skipping output. When the game disconnects, Ctrl-R connects again.

**Status:** Very early. It currently runs on macOS only, and has had little use with real games.

## Try it

You need macOS, Node.js 26 and [txiki.js](https://txikijs.org) 26.11.0 as `tjs`.

```sh
npm install
npm run build
node examples/practice-game.ts            # a small local game; leave it running
```

In another terminal:

```sh
dist/ske                                  # choose a name, host 127.0.0.1 and port 4000
```

Running `ske` without arguments in a terminal lists the running sessions and the games you have set up, and lets you start a new one. Once you're connected, the game's output appears above the line you type on. Ctrl-Shift-F searches the output, and Ctrl-C leaves while the session goes on in the background. See [all the keys](docs/usage.md#on-the-whole-screen).

Or use commands instead:

```sh
dist/ske start demo 127.0.0.1 4000        # connect, in the background
dist/ske play demo                        # Ctrl-C leaves; the session goes on
dist/ske stop demo
```

To run it as plain `ske` from anywhere, install it as `~/.local/bin/ske` with `npm run install:bin`.

To see several clients share one session, open three windows or multiplexer panes:

```sh
dist/ske start demo 127.0.0.1 4000

# In the main window, play:
dist/ske play demo

# In a second, watch the raw events:
dist/ske tail demo --json

# In a third, run a simple mapper:
node examples/room-observer.ts ~/.local/state/skeria/run/demo.sock /tmp/demo-map.json
```

A traditional MUD client such as Mudlet or TinTin++ can join in, too. Run `dist/ske bridge demo` and connect the client to `127.0.0.1`, port 7575. It gets the game's text and a line to type in; see [the Telnet bridge](docs/usage.md#the-telnet-bridge).

The same example in the [Rex](https://www.superlogical.com/rex) multiplexer:

![Three panes sharing one session: ske play on the left, with the room observer's map above the raw event feed on the right](docs/images/screenshot.jpg)

## Set up your games

Describe each game once in `~/.config/skeria/config.toml`:

```toml
[games.demo]
host = "127.0.0.1"
port = 4000
```

Then `ske demo` plays it, starting it first if it isn't running. A game can also follow the size of your window: see the `window` setting in [the configuration file](docs/usage.md#the-configuration-file).

## Write a Skeria client

A client can be in any language that can open a Unix socket and read and write JSON. Start with the [client protocol](docs/client-protocol.md) documentation and the [room observer](examples/room-observer.ts), a complete example that draws a map.

Unlike a traditional MUD client, a Skeria play session may involve several client processes at once, each communicating with the session kernel and responsible for a different part of the game, such as the interface, scripting or mapping.

**Note:** Skeria does **not** work with normal MUD clients, as it serves its own client protocol rather than Telnet. A Telnet server interface for traditional clients may come later.

## Develop

Skeria is written in strict TypeScript and compiled with txiki.js into a single executable, `ske`. Node.js is used only for tooling, tests and examples. ESLint and Prettier check the code.

```sh
npm run check      # format, lint, types, build and all tests
npm run measure    # latency, memory and catch-up; takes a few minutes
```

- [Using Skeria](docs/usage.md): commands, options and files
- [Architecture](.ai/architecture.md): how the kernel works, and why
- [AGENTS.md](AGENTS.md): rules for contributors and coding agents

## Acknowledgements

Skeria stands on the work of these projects, and thanks their authors:

- [txiki.js](https://github.com/saghul/txiki.js) (MIT), a small JavaScript runtime built on QuickJS-ng and libuv, is Skeria's foundation. It runs the kernel and the terminal client, and compiles them into the single `ske` executable.
- [Pi TUI](https://github.com/earendil-works/pi/tree/main/packages/tui) (`@earendil-works/pi-tui`, MIT) draws the terminal client: the scrolling transcript, the editor you type in, and the start screen.
- [unicode-segmenter](https://github.com/cometkim/unicode-segmenter) (MIT) divides text into characters as Unicode does, standing in for `Intl.Segmenter`, which txiki.js does not have.
- [smol-toml](https://github.com/squirrelchat/smol-toml) (BSD-3-Clause) reads the configuration file.

The tooling is [TypeScript](https://www.typescriptlang.org), [ESLint](https://eslint.org) with [typescript-eslint](https://typescript-eslint.io), [Prettier](https://prettier.io) and [Node.js](https://nodejs.org).

## License

[MIT](LICENSE)
