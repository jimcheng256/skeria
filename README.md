# Skeria

Skeria is a session kernel for MUDs: a background process that owns the connection to a game and shares it with other programs on your computer. Think of it as the core of a MUD client with everything else taken out. The interface, mapper, triggers and scripts are separate programs, and each can be stopped, debugged or replaced while the game stays connected.

Each session is its own small process. It handles Telnet, keeps a history, and serves the game's output to local downstream clients as JSON lines over a Unix socket. One client at a time can send upstream commands. Any number can watch, or catch up from any point in the history.

Skeria knows nothing about any particular game. Making sense of the text is up to the clients.

**Status:** Very early. It runs on macOS only, and has had little use with real games.

## Try it

You need macOS, Node.js and [txiki.js](https://txikijs.org) 26.11.0 as `tjs`.

```sh
npm install
npm run build
node examples/practice-game.ts            # a small local game; leave it running
```

In another terminal:

```sh
dist/ske                                  # choose a name, host 127.0.0.1 and port 4000
```

Ctrl-C leaves, and the session goes on in the background. The same with commands:

```sh
dist/ske start demo 127.0.0.1 4000        # connect, in the background
dist/ske play demo                        # Ctrl-C leaves; the session goes on
dist/ske stop demo
```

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

The same example in the [Rex](https://www.superlogical.com/rex) multiplexer:

![Three panes sharing one session: ske play on the left, with the room observer's map above the raw event feed on the right](docs/images/screenshot.jpg)

## Write a client

A client can be in any language that can open a Unix socket and read JSON. Start with the [client protocol](docs/client-protocol.md) and the [room observer](examples/room-observer.ts), a complete example that draws a map.

Unlike a traditional MUD client, a Skeria play session will often involve several client processes at once, each with its own purpose, such as mapping or scripting.

**Note:** Skeria does **not** work with normal MUD clients, because it serves its own client protocol rather than Telnet. `ske` includes a small terminal client of its own, `ske play`, which uses the same protocol as any other client. A Telnet interface for traditional clients may come later.

## Develop

Skeria is written in strict TypeScript and compiled with txiki.js into a single executable, `ske`. Node.js is used only for tooling, tests and examples. ESLint and Prettier check the code.

```sh
npm run check      # format, lint, types, build and all tests
npm run measure    # latency, memory and catch-up; takes a few minutes
```

- [Using Skeria](docs/usage.md): commands, options and files
- [Architecture](.ai/architecture.md): how the kernel works, and why
- [AGENTS.md](AGENTS.md): rules for contributors and coding agents

## License

[MIT](LICENSE)
