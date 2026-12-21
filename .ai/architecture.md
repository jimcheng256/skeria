# Skeria architecture

Updated 2026-12-21 · [Overview](overview.md) · [Decisions](decisions.md) · [Handoff and next steps](handoff.md)

This describes what is built. The [archived stage notes](archive/first-release/) have the evidence behind it. [docs/client-protocol.md](../docs/client-protocol.md) is the reference for the client protocol.

## Processes

Each session is one kernel process. It owns the connection to the game, the Telnet state, the event sequence, the history and the question of who may send. There is no central daemon.

```text
                          remote MUD
                              ⇅ Telnet over TCP
              ┌───────── session kernel ─────────┐
              │ connection → filters → events    │
              │     ↑                    ↓       │
              │ write queue           history ⇄ disk
              │     ↑                    ↓       │
              │  control  ← requests ← service   │
              └──────────────────────────────────┘
                    ⇅            ⇅           ⇅     Unix socket, JSON lines
                ske play     observer    script host    ske bridge
                                 ↓                          ⇅ Telnet, 127.0.0.1:7575
                          mapper or status             MUD clients
```

Observers, mappers and script hosts are separate processes, so that each can be suspended, debugged and restarted alone. Modules sharing the kernel's event loop would stop together at a breakpoint. No client takes part in reading from the game or answering negotiation.

- `ske serve` runs a kernel in the foreground. `ske start` launches the same thing detached and returns once it is connected or has failed.
- **The TUI is a client like any other.** It knows a kernel only through the socket. To start one, it runs `ske start --detached`, which launches the kernel, passes on its report and exits. So the kernel is never a child of the TUI, and its parent is launchd at once.
- **Giving up a start leaves nothing behind.** SIGINT, SIGTERM or SIGHUP makes `ske start` stop the kernel that it is launching and wait for it. The TUI cancels by sending it SIGTERM. Each outer process waits longer than the one inside it.
- A lock file prevents two sessions with one name. The system releases it after a crash, so a new kernel can safely replace a stale socket.
- A session ends when its connection does. The kernel saves the history, says `bye` to its clients and exits.

## Source layout

| Folder | Role |
| --- | --- |
| `src/runtime/` | Everything specific to txiki.js or macOS: sockets, files, launching, output |
| `src/transport/` | One connection to the game: state, write queue and deadlines |
| `src/telnet/` | The filters, negotiation, and one file for each option in `options/` |
| `src/session/` | The event record, lines, styles, control and the in-memory history |
| `src/storage/` | Saved history: a format-neutral interface, and the text format behind it |
| `src/service/` | The client protocol |
| `src/kernel/` | Puts a running kernel together |
| `src/config/` | The configuration file: `toml.ts`, the only user of `smol-toml`, and `games.ts`, which checks and merges it. Only the command line reads it |
| `src/cli/` | The `ske` commands. They are ordinary clients of the protocol |
| `src/tui/` | The full-screen client, loaded only by the commands that show it. It reaches a kernel only through its socket |
| `src/bridge/` | The Telnet bridge for MUD clients: the server side of Telnet, and one kernel client for each MUD client. It reaches a kernel only through its socket |

`src/telnet/`, `src/session/`, `src/transport/` and `src/service/` use no runtime-specific API.

## From bytes to events

Input from the game passes through a fixed sequence of state machines. Each has its own buffer and holds back only what it cannot settle yet.

| Order | Filter | Holds back |
| --- | --- | --- |
| 1 | Telnet controls | An unfinished command or subnegotiation, up to 64 KiB |
| 2 | UTF-8 | An unfinished character |
| 3 | Escape sequences | An unfinished sequence, up to 4,096 characters |
| 4 | Line endings | A final CR |
| 5 | Lines | The unfinished line, published live as the tail |

- **Where a read ends changes nothing in the record.** Tests cut the same session at every position, including inside every option.
- **A line is whole, and is plain text.** Styles and the original escape sequences are kept beside it, so the exact line can be rebuilt, apart from invalid UTF-8.
- **The tail is the only partial text.** It is published at once, has no number and is not in the history.
- **A prompt is marked only by GA or negotiated EOR.** For any other prompt, a client can recognize the tail and ask the kernel to commit it. The kernel never guesses.
- **A future encoding takes the place of the UTF-8 filter,** with its own buffer, and must encode commands to match. Decompression would go first.

## Telnet options

`negotiation.ts` tracks each side of each option and knows none by name. It serves either end of a connection: `remote` is always the other end. Options receive a context of the caller's choosing, and `request` asks for an option during a connection, as the bridge does for ECHO. Adding an option takes a file, a test and one line in the list. It also needs a place in `test/txiki/seams.ts`, which tests reads that end inside an option.

- **Skeria announces what it supports as soon as it connects,** and refuses everything else.
- **An option listens from our offer onward,** not only once the game agrees, because some games go on at once. GMCP is kept even from a game that never agrees.
- **Once GMCP is on, Skeria sends `Core.Hello` and `Core.Supports.Set`.** It sends no other GMCP message by itself, and passes each one it receives on unread.
- **`ClientDescription` holds everything Skeria says about itself,** apart from the window size, which can change. It is set before connecting.
- **The window size belongs to the session, not to one connection.** `Window` in `src/session/window.ts` decides it: the preset, or under follow, the size that the client in control lent, raised to at least 40 by 10. A change is applied once the size has been still for 300 ms, or at once when control passes to a client that has lent one. The Telnet protocol tells the game each new size while NAWS is on, never the same one twice, and reports it, so that the session records a `window` event.

## Events and history

- **Sequence numbers alone decide the order.** They count up from 1 without skipping. They show what the kernel observed, not which command caused which output.
- **A session ID and a sequence number name an event for good.** Each kernel run has a new ID.
- **Commands are recorded in full, before they are sent.** The exception is input sent while the game has ECHO on, whose text is left out.
- **Recent events stay in memory, up to 4 MiB,** and are written to text files as they arrive. The recorder is a position in memory, not a second queue.
- **Reading from the game pauses if saving falls far behind,** but never waits for storage that has failed. Then play goes on, recording is reported as degraded, and lost events become an explicit gap.
- **A damaged record costs only itself.** Saved files are never repaired or changed.
- **Written means handed to macOS.** It survives a crash of the kernel, but perhaps not a power failure.

## Clients

- **The kernel numbers each client that takes part,** when it first identifies, subscribes, asks for control, commits a prompt, lends a size or disconnects the game. Numbers count from 1 and are never reused within a kernel run. A connection that only asks for `status`, `sessions` or `history` gets none. `identified` and `acquired` give the number, and `hello` does not. Reconnecting or rejoining opens a fresh socket, which takes part again with a new number. A name supplied by `identify` is a display label that may change or be shared by several clients. See the [workplan](archive/participant-numbers/workplan.md).
- **Client-caused events carry their origin.** The event stores the connection number and its name at attribution time, if it has one. Identifying, renaming and leaving produce `client` events for named connections. On orderly shutdown, the upstream close is recorded, client departures are recorded, and history is flushed before the kernel sends `bye`. Earlier records can omit the origin.
- **Clients can see who is connected and who took control.** `status.connected` lists the clients that take part, in the order of their numbers, with each one's optional name and control state. The limit of 32 still counts every socket. A takeover notice carries the new holder's origin. The built-in clients identify when they play, tail, send or disconnect, and the TUI identifies on each new socket.
- **A subscription is a position in the history.** The kernel reads from memory, or from disk for a client that is far behind. There is no queue for each client, no overflow and no seam between replayed and live events. A slow client is never disconnected for it, and delays nobody.
- **Control is a numbered grant.** One client has it at a time, and any client may take it. Numbers are never reused, so a client that was suspended during a takeover cannot send with its old one. A takeover discards what the last holder had queued.
- **Nothing is ever sent twice.** The outcome of a command is written, discarded or uncertain. A client that lost the answer looks for its request ID in the history, including after rejoining with a fresh connection number.
- **A session in storage is whole or gone.** Whoever records or removes it holds a lock in its folder. Removal renames the folder before deleting it, and the next removal finishes one that was interrupted.
- **The upstream close event marks the end of the session.** Client departures can follow it. If the close is missing from storage, the end was lost or the session is still running. `bye` counts the events at the end that could not be saved.
- **A client may lend the size of its window,** without control. The kernel keeps each client's latest, uses it while that client has control under follow, and forgets it when the client leaves. Lending is optional: a client that does not show the game's lines as they arrive does not lend.
- **Replay cannot send,** because the history has no path to the connection. A client must itself avoid acting on replayed events.

## The Telnet bridge

`ske bridge NAME` is a client process, like the TUI. The kernel knows nothing of Telnet clients. See the [workplan](archive/telnet-bridge/workplan.md).

- **It listens on `127.0.0.1` only, on port 7575,** `bridgePort` in `src/bridge/bridge.ts`. The port is passed to `runBridge` as a setting, for an option or the configuration file later. One more kernel socket, which never identifies, waits for `bye`.
- **Each MUD client has a kernel socket of its own,** named `telnet ADDRESS:PORT`, so it has its own number, subscription and grant, and counts towards the 32 clients.
- **Output is the game's own.** Each line is rebuilt from its text and controls, without broken sequences. A growing tail is sent once. Prompts end with EOR for a client that agreed to it, and GA otherwise, so SUPPRESS-GO-AHEAD is refused. Notices are those of `ske play --plain`.
- **Input follows `ske play --plain`:** `CommandQueue`, control asked for on connecting, and `--take` to take it. A line typed without control is refused with a notice that names who has control.
- **The bridge offers ECHO only while the game hides input,** and asks each client for NAWS, whose size it lends with `resize`. It refuses every other option, GMCP and CHARSET included. Output is UTF-8.
- **It reads from the kernel only as fast as each MUD client takes its output.** A client that stops reading delays nobody else.
- **It ends with its session.** On `bye`, it tells each MUD client and exits. A signal stops the bridge alone.

## Rules learned from the runtime

These apply to txiki.js 26.11.0. Check them at every upgrade. `probe/` checks the basic runtime behavior, and the packaged tests of `ske` check launching. [Stage 1](archive/first-release/stage-1-runtime.md) has the full list.

- Cancel a connection with `socket.close()`. `writer.abort()` can hang.
- Never use `console` in the kernel, because a full pipe blocks everything. Write command output to `/dev/stdout`, and try again when it is full.
- Never decode outside bytes with `TextDecoder`. One damaged character can corrupt the text after it. Use `Utf8Filter`. The [draft bug report](../etc/txiki-textdecoder-bug.md) has the evidence.
- A client that disconnects before it is accepted would end the process. `local-server.ts` overrides an internal method to prevent that, and refuses to start if the method is missing.
- A TCP client that closes or resets before it is accepted does not end the process, unlike one on a Unix socket. `listenLoopback` keeps the guard anyway, and the probe checks this.
- `DecompressionStream` dropped the bytes after the end of a compressed stream in a quick check. This matters if MCCP2 is ever added.
- The only built-in compression is DEFLATE, as `gzip`, `deflate` and `deflate-raw`. Brotli, Zstandard and LZ4 are refused. Gzip made 511 KB of saved history 10.8 times smaller in 8 ms, but that history was mostly repetitive test pages, so expect less from real play. If history is ever compressed, compress only finished files, each as a single stream.

## Rules learned from Pi TUI

These apply to `@earendil-works/pi-tui` 1.10.0. Check them at every upgrade, too.

- Never ask the terminal to report key releases. `matchesKey()` takes one for another press, and input listeners receive them unfiltered. `terminal.ts` therefore asks for the Kitty keyboard flags 1 and 4, but not 2.
- Draw every underline as a single one. Pi TUI does not understand the codes for the other kinds where it wraps a line, and can lose the color as well. `plainUnderlines` in `src/cli/render.ts` replaces them.
- It brings its own keys for editing, scrolling and search, which [docs/usage.md](../docs/usage.md#on-the-whole-screen) lists and `test/tui.test.ts` tries. Its keys for jumping between prompts do nothing here, because Skeria marks none for it.
- It expects Node. The build points its imports at the stand-ins in `src/tui/` (see `scripts/pi-tui-aliases.sh`), and `setup.ts` changes global timers. This is why a kernel must never load it.

## Targets

`npm run measure` checks the built program against these. All are met. [Stage 0](archive/first-release/stage-0-baseline.md#targets-and-measurement) has the method and [stage 8](archive/first-release/stage-8-independent-clients.md#measurements) the results of the first release.

| Measure | Target |
| --- | --- |
| Latency in either direction | p50 2 ms, p99 10 ms. With a client suspended, p99 10 ms |
| Resident memory | 32 MB idle, 64 MB under load |
| Catch-up | 10,000 events in 1 s |
| Start after a crash with 100 MB of history | 5 s |
| Executable | 8 MB |

With the built-in TUI, on 2026-12-19: a worst p99 latency of 2.6 ms, 6.8 MB idle, 14.2 MB under load, catch-up in at most 0.55 s, and a start after a crash in 53 ms. The executable is 6.9 MB, which leaves little room for more packages.

## Known limits

- Nothing limits how much history and logs take, except that the user can remove sessions with `ske remove` and `ske prune`. A log is set aside when a kernel starts and finds it over 1 MB, so one long session can still exceed that. The only protection against a power failure is what macOS provides. See [future concerns](decisions.md#future-concerns).
- Settings can be changed only in code.
- Output that arrives while a player types in `ske play --plain` appears in the middle of the line.
- The TUI loads older history one page at a time through the client protocol. It retains up to 10,000 transcript entries. Reaching the cap stops backfill, and new output evicts the oldest entries. Manual loading is the default. The internal automatic modes load at the top or after 500 ms with no input or transcript change. Search (Ctrl-Shift-F) covers the retained output. Earlier sessions in the same window give way to older pages of the current one, oldest first.
- A game that ignores NAWS, or reads it only at login, keeps its own idea of the width. The kernel knows only what it told the game.
- Ctrl-R in the TUI reconnects after a session ends: it starts a new session with the same name, host and port, or joins one that another client started. It waits up to 3 seconds for the ended kernel to give up the name, or for a new one that holds the name to listen. Nothing reconnects by itself. The one automatic step is a single attempt to rejoin when the TUI's socket closes without `bye`. Rejoining subscribes after the last event shown, up to the scrollback cap, and settles commands that were on their way by their request IDs. `ske play --plain` does neither. See [the workplan](archive/tui-reconnect/workplan.md) and the 2026-12-20 decisions.
- A game may wrap its text to the width it was told, and those line breaks stay in the history. The kernel never rewraps them.
- 32 clients can connect. When they have, `ske status`, `stop` and `shutdown` cannot.
- Text in an encoding other than UTF-8 or US-ASCII is damaged.
- The bridge's port is fixed at 7575, so one session at a time can be bridged, and knit's default port clashes with it. MUD clients get only the main view: no GMCP, and UTF-8 output whatever the client expects.

## Still open

- Whether one process for each session stays right once several run at a time.
- Whether remote clients need a network protocol, once a remote terminal session has been tried.
