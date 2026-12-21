# Workplan: a Telnet bridge for traditional MUD clients

Agreed 2026-12-20, completed 2026-12-21 · [Handoff](../../handoff.md) · [Decisions](../../decisions.md) · [Architecture](../../architecture.md) · [Client identity](../client-identity/workplan.md)

## Goal

A traditional MUD client such as Mudlet, TinTin++, MUSHclient or plain `telnet` connects to `127.0.0.1:PORT` and plays a running Skeria session. It sees the game's output with its colors and prompts, as if it were connected to the game itself. It can send commands when it has control, and it hides input while the game asks for a password. Each such client is a separate, named client of the kernel, so `ske status` lists it and the history says what it sent.

### What it is not for

Skeria provides scripting and automation that do not depend on any one client, and lets several clients play one session at once. The bridge serves that second aim. It gives a traditional client the main view: the game's text, its colors and prompts, and a line to type in. **Full compatibility with those clients is a non-goal.** Their mappers, GMCP-based interfaces and scripting engines work only as far as they happen to with what the bridge already provides. Neither GMCP nor CHARSET is passed on, and the bridge adds nothing to support any one client.

## Before implementation

- **The kernel speaks only the client protocol,** JSON lines over a Unix socket. It has no TCP listener and speaks Telnet only to the game.
- **Client identity is done.** Every socket has a number, may name itself with `identify`, and every event that it causes records its origin. The identity plan left this bridge for later, with names such as `telnet 127.0.0.1:52344`.
- **The Telnet code is written for the client side.** `Tokenizer` in `src/telnet/tokenizer.ts` splits any Telnet stream and has no sense of direction. `Negotiation` is generic over options and sides, but it takes a `ClientDescription`, and `supportedOptions` is Skeria's list as a client. `TelnetProtocol` is the client filter chain.
- **`src/runtime/local-server.ts` listens on a Unix socket only.** txiki.js 26.11.0 has `tjs.listen("tcp", host, port)`. Whether a TCP client that leaves before it is accepted ends the process, as one does on a Unix socket, is untested.
- **`ske play --plain` is the closest client.** It identifies, asks for status and control, subscribes to readable kinds, sends lines through `CommandQueue`, hides typing while the game echoes, and names who took control. The bridge does the same for each Telnet connection, with Telnet instead of a terminal on the other side.

## From knit

knit is a Telnet proxy whose clients connect to `127.0.0.1:7575` (see `../knit/docs/architecture.md` beside this repository). It is evidence, not a requirement:

- **Each downstream connection owns its option state,** and an option that one client refuses affects no other client and not the game.
- **It refuses ECHO from the client, and offers ECHO to a client only to hide private input.**
- **It asks each client for its window size** but never changes the game's size with it. Skeria differs: under follow, the client in control lends its size.
- **It doubles every IAC** and pads a lone CR in plain NVT mode.
- **It offers the game's chosen character set to each client,** without transcoding.
- **It listens on loopback by default,** and warns when told to listen on every interface.

It also asked clients for LINEMODE and BINARY and had in-band commands such as `;control`. This plan leaves those out to begin with. See the open questions.

## The design

### A separate process, as a client

- **`ske bridge NAME [--take] [--last N]`** runs in the foreground. It listens on `127.0.0.1` only, prints the address and port it listens on, and serves the session named `NAME`. The port is always a known one, never chosen by the system: 7575, from a named constant. The bridge takes its port as a setting, so that an option or the configuration file can supply it later, as the window size was settable in code before it could be configured. There is no `--port` yet. If the port is taken, the bridge fails and says so.
- **The session must be running.** Otherwise `ske bridge` fails, as `ske tail` does. It does not start a game.
- **The kernel does not change.** If the bridge turns out to need something the protocol lacks, the protocol gains it, following decision 44. A bridge that crashes or is stopped under a debugger costs the session nothing.
- **Each Telnet connection gets its own kernel socket.** So each has its own client number, subscription and control grant, and the kernel's 32-client limit counts them. It identifies as `telnet 127.0.0.1:52344`, the address of its peer.
- **The bridge ends with the session.** On `bye`, it sends each Telnet client a last notice, closes them and exits. If a kernel socket closes without `bye`, the bridge closes that Telnet client with a notice and does not rejoin. Stopping the bridge with a signal closes every Telnet client and leaves the session running.
- **Code lives in `src/bridge/`.** Like the TUI, it may reach a kernel only through its socket. An ESLint rule keeps out `kernel`, `storage` and `transport`, and allows only types from `session`. It may use `telnet/tokenizer.ts` and `telnet/utf8.ts`. `listenTcp` joins `src/runtime/`.

### Telnet with the MUD client

The bridge is the server side of the Telnet connection.

| Option   | What the bridge does                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| ECHO     | Offers `WILL ECHO` while the game echoes (a password), and `WONT ECHO` after. Never echoes what is typed     |
| EOR      | Offers `WILL EOR`. A client that agrees gets `IAC EOR` after each prompt; others get `IAC GA`                |
| NAWS     | Asks `DO NAWS`. Each size the client reports is lent with `resize`. It takes effect only under follow, in control |
| SGA      | Refused on both sides, so that GA still marks prompts for a client that refuses EOR. With ECHO on and SGA off, BSD `telnet` hides a password but still sends whole lines |
| Others   | Refused, including TTYPE, CHARSET, GMCP, MCCP, MSDP and MXP                                                |

Options are listed and handled as on the client side: a file for each and a list. The bridge reuses `Tokenizer` and, if a small change lets it take a different description, `Negotiation`. Otherwise it gets a short negotiator of its own. Increment 1 decides.

### Output

- **A line is sent as the game sent it.** Its `text` with its `controls` put back is the original line, apart from invalid UTF-8. `broken` controls are left out, as they are for a terminal. Each line ends with CRLF, and a CR alone is followed by NUL. Output is UTF-8, which never contains the byte 255, so there is no IAC to double.
- **The tail is sent as it grows,** so that a prompt without a mark, such as `Name: `, appears at once. The bridge remembers how much of the current tail the client has. When the next tail or the `line` that ends it extends that, only the rest is sent. If it does not, which should not happen, the bridge sends a line break and the whole of it.
- **Prompts are marked for the client.** A line ending in `ga`, `eor` or `committed` gets no line break, and `IAC EOR` or `IAC GA`. A line ending in `limit` gets none either, and `closed` gets CRLF.
- **Other events are notices,** as in `ske play --plain`: connecting and disconnecting, who took control, commands that failed, and commands that other clients sent (`> look`). The client's own commands are not shown again, because it shows them itself. A notice begins with `-- `, ends with CRLF, and starts on a line of its own if a tail is showing.
- **A new Telnet client first sees recent history,** the last 20 lines as with `ske play --plain`, or as many as `--last` says, then a notice that it is live.
- **Replayed events are only shown.** Nothing the bridge does acts on them.

### Input

- **The bridge collects lines.** It takes Telnet controls out with `Tokenizer`, decodes UTF-8 with `Utf8Filter`, and ends a line at CR LF, CR NUL or LF. A line sends with `send`, including an empty one, which games use. A line over the 4 KiB limit is refused with a notice.
- **Control works as for `ske play --plain`.** A Telnet client asks for control when it connects, without taking it, unless the bridge was started with `--take`. What it types while another client has control is refused with a notice that says who has it.
- **Passwords are hidden by the game's rules,** not the bridge's. The kernel already leaves out the text of input sent while the game echoes.

### What `ske` shows

- **`ske status`** lists each Telnet client by its name and number, as it does for any client. Nothing new is needed.
- **`docs/usage.md`** gains `ske bridge`, how to point a MUD client at it, and that it offers the main view only. Output is always UTF-8, so a client that decodes another character set by default, as Mudlet does with ISO-8859-1, must be set to UTF-8 by hand.

## Increments

0. **This workplan.**
1. **Telnet as a server.** `listenLoopback` in `src/runtime/local-server.ts`, with a probe check for a client that leaves before it is accepted. The bridge's options; an input line collector; output that ends lines and marks prompts. Unit tests, including every place a read can end, as `test/txiki/seams.ts` does for the client side.
   Built: `Negotiation` takes any context for its options, can ask for an option during a connection with `request`, and accepts an answer to its own request on a side that it would refuse as an offer. TCP clients that close or reset before they are accepted did not end the process in the probe, but the listener keeps the guard that Unix sockets need. `src/bridge/` has the options, `TypedLines` and `TelnetPeer`, and an ESLint rule that keeps the kernel out of it. Implemented in `dadfce0`.
2. **`ske bridge`.** One kernel socket for each Telnet connection; identifying; recent history; lines, tails and notices; sending under control; ECHO and NAWS; ending with the session and with a signal. Packaged tests against the local practice game with a scripted Telnet client. `docs/usage.md`.
   Implemented in `5970652`. Built: `src/bridge/output.ts` rebuilds each line from its text and controls, leaving out broken ones, and sends only what a growing line adds. `src/bridge/connection.ts` serves one MUD client with `CommandQueue` and the notices of `Renderer`, as `ske play --plain` does, and reads from the kernel only as fast as the client takes its output. It learns who has control from `status`, `revoked` and live `control` events. `src/bridge/bridge.ts` holds one more kernel socket, which only waits for `bye`, and the port, 7575, as `bridgePort`. A MUD client that connects after replayed events sees `-- the lines above came before you connected`. The packaged test uses the real port, and skips itself if another program has it.
3. **Documentation.** The overview, architecture, decisions and handoff.
   Implemented in `4aae2f0`. The user then tried a MUD client by hand against the local practice game, and the workplan was archived.

All increments were reviewed. The handoff check passed, including 109 packaged tests.

## Verification

- **Negotiation:** the bridge's offers; a client that agrees to each, refuses each, or says nothing; NAWS before and after agreement, malformed and zero sizes; reads that end at every byte.
- **Output:** a line with styles and unknown controls arrives byte for byte; ÿ arrives as UTF-8, not as IAC; a growing tail is sent once, never repeated; a tail that a `line` ends; prompts with GA, EOR and committed, to clients with and without EOR.
- **Input:** CR LF, CR NUL and LF; a line split across reads, including inside a UTF-8 character and an IAC; empty lines; an over-long line.
- **Sessions:** two Telnet clients and the TUI on one session, each listed in `status` with its name; a takeover named in the Telnet client's notice; password input hidden with ECHO and left out of the history; `bye` closes every Telnet client and the bridge; stopping the bridge leaves the session running; the 33rd client is refused politely.
- **By hand, with the user's approval of the client:** Mudlet or TinTin++ against the local practice game. No live game.

## Open questions

None at present.

## Decisions in this plan

1. **The bridge gives traditional clients the main view only.** Full compatibility with them is a non-goal. Their mappers, GMCP interfaces and scripting engines are supported only incidentally. Scripting and automation belong to Skeria's own clients, which do not depend on any one MUD client. (User, 2026-12-20.)
2. **GMCP and CHARSET are not passed on to bridge clients.** Output is UTF-8. If the bridge ever speaks GMCP, it will not be a pass-through of the game's messages. Skeria interprets the game and offers clients what it makes of it; it is not a transparent proxy. Compare an agentic coding TUI, which can call and operate a Unix shell but is not one. (User, 2026-12-20.)
3. **The kernel stays small.** Core features outside it, such as this bridge, are `ske` commands that run as separate processes and talk to the kernel through its socket. Scripting, mappers and anything likely to be game-specific are separate programs with code of their own. (User, 2026-12-20.)
4. **The bridge is started by hand,** with `ske bridge NAME` in the foreground. It is not started by default. Starting it through configuration may come later. (User, 2026-12-20.)
5. **A line typed without control is refused** with a notice that says who has it. `--take` makes each new Telnet client take control when it connects. (User, 2026-12-20.)
6. **A new Telnet client sees the last 20 lines,** and `--last` changes that. (User, 2026-12-20.)
7. **Telnet clients are named `telnet ADDRESS:PORT`,** from their peer's address. Asking the client for its name with TTYPE or MNES is deferred. (User, 2026-12-20.)
8. **The port is always explicit:** 7575, a named constant in the code, passed to the bridge as a setting so that it can become an option or a configuration key later. There is no `--port` for now. The system never chooses one. (User, 2026-12-20.)
9. **The bridge serves a session that is already running,** and fails otherwise. (User, 2026-12-20.)
10. **The bridge ends with its session.** It closes its Telnet clients and exits. Whether it should outlive the session and serve the next kernel of the same name is settled at the end of the wider configuration work. (User, 2026-12-20.)

## Left for later

- **Choosing the port,** with `--port` or in `config.toml`.
- **Starting the bridge through configuration,** with the wider configuration work. A game in `config.toml` that lists a Telnet port would start a bridge for it, and the bridge would join the game's running session or start one, as the TUI does. Showing the port in `ske list` or on the start screen belongs there too.
- **A bridge that outlives its session,** and serves the next kernel of the same name after Ctrl-R or a new start. Decide this at the end of the wider configuration work.
- **One bridge for every game,** to consider after the configuration work. A single `ske bridge` without a name would let each inbound Telnet connection choose any game defined in `config.toml`, then join its running session or start one, as plain `ske` does with its start screen. Until then, the one fixed port allows one bridge, and so one bridged session, at a time.
- TTYPE and MNES, to name each Telnet client after the client it is.
- LINEMODE and BINARY, if a client needs them for the main view. MCCP, MSDP, MXP and MSSP are not planned, as GMCP and CHARSET are not.
- Listening on another address. A public endpoint stays outside the scope; access from elsewhere is by a remote terminal session.
- In-band commands for the bridge, such as taking control from inside a MUD client.
