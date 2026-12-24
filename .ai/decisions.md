# Skeria decision record

Decisions confirmed by the user. They take precedence over draft text in the other planning documents.

## 2026-12-19: First-pass scope

1. **Privacy handling is limited to Telnet ECHO.** While the server has ECHO enabled, record and publish that input was sent but omit its body. Record all other commands and all server output in full. Build no other redaction or canary checks, and do not raise further questions about sensitive data in the journal. The repository rules against committing credentials and session captures still apply, and fixtures stay synthetic.
2. **Prompts need an explicit signal.** Mark a line as a prompt only for GA or negotiated EOR. Publish unterminated text promptly as the tail (see 12), with no timeout or pattern heuristic in the kernel. Observers may infer prompts. Fixtures cover both signalled and unsignalled prompts.
3. **Upstream TLS is out of scope.** Support plain TCP only. Do not probe TLS or let it influence runtime or adapter choices.
4. **Lodo is a toolchain reference only.** Its `package.json` (`../lodo/package.json`) shows how txiki.js types and TypeScript are installed. Do not consult the project for code examples or direction.
5. **macOS on this machine is the only target.** Pin txiki.js (`tjs`) 26.11.0. Linux and Windows come later. Keep them in mind when abstracting runtime-specific code, but do not let them block current work.
6. **All clients are trusted.** Skeria is single-user and local-only. One client holds command authority at a time, and any client may take it without the holder's cooperation. Notify the previous holder and reject its stale grant. A reconnect also clears the grant.
7. **History survives a kernel restart.** Each kernel run gets a unique session ID, separate from its friendly name. Cursors are scoped to that ID. Clients may read earlier sessions' history read-only.
8. **Skeria's plans are definitive.** Knit, Loupe, Atlantis and Atelier are precursors from which Skeria intends to diverge. Where their code or plans conflict with Skeria's, follow Skeria's. Use them as evidence, not as requirements.
9. **Prettier and ESLint are the code quality checks.** Add both with the first code in stage 1, as local dev dependencies, alongside the strict type-check. Run all three before handoff.
10. **The kernel runs as `serve` or `start`.** `serve` stays in the foreground. `start` launches the same command detached with `setsid` and returns once it is ready or has failed. `flock` prevents duplicates. The macOS calls stay in `src/runtime/darwin.ts`. See [stage 1](archive/first-release/stage-1-runtime.md#launch-model).
11. **Optional Telnet protocols come right after the first release.** GMCP, CHARSET, TTYPE, NAWS and MCCP2 stay refused through stage 8. They are the likely next work after it, before any further experiments with live remote servers. See [stage 3](archive/first-release/stage-3-telnet.md#options-evaluated-and-left-off) and [stage 9](archive/first-release/workplan.md#9-add-optional-protocols).
12. **History entries are whole lines.** Only the newest server text, the tail, may be partial. The tail is published live, has no sequence number and is not in the history. A newline, a prompt mark or the end of the connection turns it into an entry. Sending a command never divides a line. A line's time is when its first byte arrived after the previous newline or prompt mark, so an unmarked prompt is numbered after its answer but dated before it. See [stage 4](archive/first-release/stage-4-session-record.md#lines-and-the-tail).
13. **An entry is identified by its session ID and sequence number.** Kernel runs get a UUIDv7. The identity is assigned above the storage layer, so every storage format keeps the same one.
14. **Storage sits behind a format-neutral interface.** Text files come first. SQLite or another format may follow.
15. **Play continues when recording fails.** Report that recording is degraded, and mark the lost range once it recovers.
16. **The in-memory history limit is the constant `historyMemoryBytes`,** 4 MiB. Making it configurable comes later.
17. **Automation acts on whole lines.** A script waits for a finished line before reacting. The only exception is a tail that the script's or observer's own heuristic recognizes as a prompt. The kernel supplies the tail and makes no such guess.
18. **Clients can watch the partial line and end it.** The kernel will publish an event whenever more of an unfinished line arrives. A client that recognizes an unterminated prompt can ask the kernel to finish and commit that line. The first part arrived in stage 6. The second arrived in [stage 7](archive/first-release/workplan.md#7-add-controlled-input).
19. **Input passes through a sequence of filters, as in Atlantis.** Each is a state machine with its own buffer: Telnet, UTF-8, escape sequences, line endings, then lines. UTF-8 is the only encoding, and only complete code points are ever emitted. Partial-line events carry decoded text, so half a character produces none. See [stage 3](archive/first-release/stage-3-telnet.md#filter-chain).
20. **Never decode external bytes with the runtime's `TextDecoder`.** In txiki.js 26.11.0 one truncated character can corrupt all the non-ASCII text after it. Use `Utf8Filter` in `src/telnet/utf8.ts` for anything from a server, a client or disk. Reconsider only when a pinned runtime passes the comparison in `test/utf8.test.ts`. The [draft bug report](../etc/txiki-textdecoder-bug.md) has the evidence; the user will edit and file it.
21. **Files follow the XDG Base Directory layout, on macOS too.** History is data, because it cannot be recreated: `$XDG_DATA_HOME/skeria/history`, by default `~/.local/share/skeria/history`. Logs go in `$XDG_STATE_HOME/skeria/log`. Sockets and locks go in `$XDG_RUNTIME_DIR/skeria`, or in `$XDG_STATE_HOME/skeria/run` when that is not set. Settings go in `$XDG_CONFIG_HOME/skeria`. See `src/runtime/locations.ts`.
22. **A line is plain text, with everything else beside it.** `spans` give the style. `controls` keep every escape sequence exactly as sent and in its place, including unknown and broken ones, so the original line can be rebuilt and a later version can interpret more. The usual SGR styles are understood. Atlantis's private sequences are not. The one loss is bytes that were not valid UTF-8, which are already U+FFFD.
23. **User documentation lives in `/docs`.** Update it with any change to commands, options, file locations or the client protocol.
24. **Commands are never resent or checked for duplicates.** Each `input` event records the client's request ID, so a client that lost the answer can find out what happened.
25. **A takeover discards the last holder's queued commands.** Leaving or releasing control does not.
26. **The project is Skeria and its program is `ske`.** Files, folders and XDG locations keep the project's name.
27. **A session ends when its connection does.** The kernel saves the history, tells its clients and stops. There is no reconnecting within a session. `ske list` shows only current sessions; saved ones need `--all`.

### Optional protocols

28. **Skeria asks for GMCP when it connects,** and also accepts it whenever the server offers it. Once on, the kernel sends `Core.Hello` with its name and version, then `Core.Supports.Set` with the packages it wants. Keep every message, even from a server that has not agreed to GMCP. Accept every message, including packages nobody requested, and pass each on as its own event. Sending GMCP requires control. Choosing packages comes later.
29. **Terminal type (with MTTS) and CHARSET work as in Atlantis,** except that the client names itself Skeria. It also requests a character set itself, as Knit does.
30. **The window size is Knit's fixed 100 × 24.** It can be set in code before connecting, for later configuration, but has no command-line option. Wrapping is to be revisited after this first pass.
31. **MCCP2 stays refused.** This replaces its place in decision 11.
32. **Stage 9 is reviewed as a plan before any code is written.** See the [plan](archive/first-release/stage-9-optional-protocols.md).
33. **Each Telnet option has its own TypeScript file.** Shared negotiation code knows no option by name, so options can be added and maintained separately.
34. **Skeria announces what it supports when it connects, as Knit does.** That is window size, SUPPRESS-GO-AHEAD, terminal type, character set, EOR and GMCP.
35. **Anything specific to one game stays out of this repository,** including scripts for testing against it.
36. **Nothing is removed from the history unless the user asks.** Once there is a configuration file, users may set their own policy for removing sessions and rotating logs.
37. **A saved session is kept or removed as a whole.** History is also for reviewing offline, and for separate tools that turn it into something easier to read, such as plain text, ANSI text or HTML. This is a main reason for Skeria to support a collection of small tools instead of being one large client.
38. **A power failure may lose the last moments of a session.** Events are handed to the operating system as they arrive, and are not forced to the physical disk.
39. **A session being recorded cannot be removed.** The kernel holds a lock in the session's folder while it records.
40. **`ske remove` deletes the sessions it is given. `ske prune` selects them by a rule and only lists them,** unless `--delete` is added. It needs a rule and has no default one. `--force` is for overriding a refusal, as in `ske shutdown`.
41. **The kernel's logs are for debugging and may be trimmed.** They are not play history. They are files because `console` calls can block the kernel.
42. **`ske list --all` shows the last 8 characters of a session's ID, and commands accept them.** The beginning is the time, so it does not tell sessions apart. If it fits several sessions, refuse and list them. `--json` always has the full ID.

### The built-in TUI

43. **`ske` has a small TUI of its own.** This replaces the spike's advice to make it a separate program. In a terminal, `ske play NAME` opens it, and plain `ske` opens a start screen with the running sessions and a form for a new one. `--plain`, a pipe or `TERM=dumb` gives the line client.
44. **The TUI and the kernel are always distinct processes, and the Unix socket is their only interface.** They may be the same binary. The TUI uses only the public client protocol. If something is missing, the protocol gains it.
45. **A kernel started from the TUI is detached and is not its child.** The TUI runs `ske start`, which launches the kernel, reports and exits. Closing or killing the TUI never ends a session.
46. **All UI code is in `src/tui/`, and everything else reaches it only through `import()`.** It changes globals such as the timers, so a kernel must never load it. ESLint checks this, and that the TUI imports nothing from inside the kernel.
47. **The first runtime packages are `@earendil-works/pi-tui` 1.10.0 and `unicode-segmenter` 0.17.3,** at exact versions and bundled into `ske`.

## 2026-12-20: TUI history insertion

**Apply history pages as soon as they arrive.** Keep the separate trigger for each automatic mode and the single pending page limit. In the wrapped synthetic workload, deferring insertion until 500 ms of quiet reduced live-output p95 by 17–20 ms and changed draft and command p95 by less than 1 ms. Page-insertion p95 increased by about 0.51 seconds. The user decided that the gain did not justify the added delay. The experiment, tests and benchmark are preserved in `878b790`. [Increment 4 measurements](archive/tui-history-backfill/workplan.md#increment-4-measurements)

## 2026-12-20: TUI reconnect and rejoin

From the [workplan](archive/tui-reconnect/workplan.md#decisions-in-this-plan).

1. **Reconnecting starts a new session** with the same name, host and port: a new kernel, a new connection to the game and a new session ID. Decision 27 stands. A session ends with its connection, and the kernel never reconnects.
2. **Rejoining attaches a client again to the same running session,** after only its socket was lost. It is never called reconnecting, in code, messages or documentation.
3. **In the TUI, Ctrl-R acts at once** after a session ends or is lost, including an end that the player chose. The status line says whether it will reconnect or rejoin.
4. **Nothing reconnects by itself.** Automatic reconnecting may come later, with a configuration file. The TUI tries once to rejoin by itself when its socket closes without `bye`, because rejoining opens no connection to the game.
5. **A full-width divider drawn by the TUI separates sessions** in one transcript. Older pages are loaded only for the current session, and go between its divider and its first line.
6. **Rejoining never repeats or skips output.** It resumes after the last event shown, up to the scrollback cap, and says how many events it left out beyond that.
7. **Rejoining settles commands in flight** by their request IDs in the missed events, and returns those that the kernel never accepted to the composer.
8. **The current session comes first in the TUI's scrollback.** When the cap is reached, a page of the current session, loaded by hand or automatically, may evict earlier sessions' output, oldest first. Loading stops only at the start of the current session or when it alone fills the cap.

## 2026-12-20: The configuration file, and the window size

From the [workplan](archive/games-config-and-window-size/workplan.md#decisions-in-this-plan).

1. **The file is TOML,** `$XDG_CONFIG_HOME/skeria/config.toml`, read with `smol-toml` 1.9.1, pinned. Only `src/config/toml.ts` uses its API, so that it can be replaced or vendored.
2. **Games are keyed by name:** `[games.NAME]`, with `host` and `port` required and `window` optional. Unknown keys and tables are errors.
3. **`[defaults]` holds settings for every game,** and a game's own settings override it. At first it holds only `window`.
4. **Only the command line reads the file.** The kernel is always given explicit settings, so `serve` behaves the same with or without one.
5. **The window is fixed by default.** Under follow, the client in control may lend its size, and the preset applies when none is lent. A lent size is raised to at least 40 columns and 10 rows.
6. **Lending is optional for every client.** The kernel never assumes that a client shows the game's lines as they arrive.
7. **The kernel never rewraps what the game sends.** Each size the game is told is recorded as an event.
8. **Commands take precedence over game names** in `ske NAME`.
9. **Reconnecting reads the file again before it connects.** A running session never rereads it.
10. **Configured games are listed on the start screen only.** `ske list` stays about sessions, for scripts.

## 2026-12-20: Client identity and attribution

From the [workplan](archive/client-identity/workplan.md#decisions-in-this-plan).

1. **Connection numbers identify sockets.** The kernel assigns them in acceptance order and keeps them for the life of the socket. Numbers are scoped to the kernel run. A TUI rejoin gets a new number and still reconciles in-flight commands by request ID.
2. **Names are display labels.** Clients may rename themselves or share a name. The kernel accepts 1 to 64 Unicode code points, excluding control characters and unpaired surrogates. Repeating the current name records no event.
3. **Attribution is stored with each client-caused event.** The origin holds the connection number and its name at the time, so renaming leaves earlier records intact. The journal records named clients identifying, renaming and leaving, including departures on orderly shutdown. Protocol and record versions remain 1.
4. **Built-in clients that play, follow, send or request disconnect identify.** Queries remain anonymous. Status shows the roster and who controls the session. Takeover notices include the new holder's origin and play displays its name or number.

## 2026-12-20: The Telnet bridge

From the [workplan](archive/telnet-bridge/workplan.md#decisions-in-this-plan).

1. **The bridge gives traditional MUD clients the main view only.** Full compatibility is a non-goal. Their mappers, GMCP interfaces and scripting engines are supported only incidentally. Scripting and automation belong to Skeria's own clients, which do not depend on any one MUD client.
2. **GMCP and CHARSET are not passed on to bridge clients,** and output is UTF-8. If the bridge ever speaks GMCP, it will offer what Skeria makes of the game, not pass the game's messages through. Skeria is not a transparent proxy, as an agentic coding TUI can operate a Unix shell without being one.
3. **The kernel stays small.** Core features outside it are `ske` commands that run as separate processes and talk to the kernel through its socket. Scripting, mappers and anything likely to be game-specific are separate programs with code of their own.
4. **The bridge is started by hand,** with `ske bridge NAME` in the foreground, never by default.
5. **A line typed without control is refused** with a notice that says who has it. `--take` makes each new Telnet client take control when it connects.
6. **A new Telnet client sees the last 20 lines,** and `--last` changes that.
7. **Telnet clients are named `telnet ADDRESS:PORT`.** TTYPE and MNES, to name them after the client, are deferred.
8. **The port is always explicit:** 7575, a constant passed to the bridge as a setting, so that it can become an option or a configuration key later. The system never chooses one.
9. **The bridge serves a session that is already running,** and fails otherwise.
10. **The bridge ends with its session.** Whether it should outlive its session, whether a game in `config.toml` that names a Telnet port should start one, and whether one bridge should serve every configured game are settled with the wider configuration work.

## 2026-12-21: Numbers for clients that take part

From the [workplan](archive/participant-numbers/workplan.md#decisions-in-this-plan). This revises decision 1 of client identity.

1. **A client number names a client that takes part in a session,** not every socket. It is given on the first request that can cause an event or that other clients can see: `identify`, `subscribe`, `acquire`, `commit`, `resize` or `disconnect`.
2. **`hello` no longer carries the number.** `identified` and `acquired` do. The protocol version stays 1.
3. **`status` lists only the clients that take part.**

## 2026-12-22: Keeping quiet connections open

1. **The kernel sends IAC NOP every 60 seconds,** as Atlantis does, once the server has sent any Telnet negotiation. Three sessions with one game had ended with `ETIMEDOUT` after a quiet spell, noticed only when the user typed.
2. **It does not use TCP keepalive.** txiki.js lets a program set only the first delay. After that, libuv sends a probe each second and gives up after ten, so a short loss of the network would end a quiet session. A NOP is ordinary data, which TCP goes on sending for longer.
3. **A NOP is not recorded,** because it is neither input nor a change of state. None is sent while something else is waiting to be sent.

## 2026-12-23: Client commands, activities and lent control

Details are in the archived workplans for [client commands](archive/client-commands/workplan.md) and [activities](archive/activities/workplan.md).

1. **The kernel only routes** commands and activities. It checks shapes, sizes and limits, and gives neither a meaning.
2. **Calls, their results and activities are saved.** Offers, progress and completions are not. A provider gets calls as messages of their own and never from the history, so replay cannot run a command.
3. **Every call and every activity ends once.** The kernel ends those of a client that leaves.
4. **Stopping is a request** to the owner, which ends its activity itself. `/stop` in the TUI is for calls and activities.
5. **Lines that begin with `/` never reach the game** from the TUI, unless they are written as `\/`.
6. **Control is lent by the TUI, not by the kernel.** The TUI takes control back once a client that it called has released it. The first Ctrl-T asks that client to stop, and the second takes control at once.

## Future concerns

Not to be addressed now.

- Policies set by the user for removing sessions and rotating logs. These need the configuration file.
- How the history limit is configured.

## TUI output alignment

When the wrapped transcript fits, its last row sits immediately above the status line. A layout spacer absorbs the unused height above the scroll view. The spacer has no transcript rows, so history and search continue to use the transcript's own row indices.

## Toolchain observations, 2026-12-19

- Lodo declares `typescript` ^6.0.3 and `@txikijs/types` ^26.4.0 as dev dependencies, and bundles with `tjs bundle src/main.ts dist/bundle.js`. No global `tsc` is needed.
- The installed `tjs` reports v26.11.0. Check that the types version chosen for Skeria matches this pinned runtime.
- Skeria pins `typescript` 6.0.3, because `typescript-eslint` 8.76.0 does not support TypeScript 7, and `@txikijs/types` 26.11.0, which matches the runtime. See [stage 1](archive/first-release/stage-1-runtime.md).

## Client messages

Client messages are ordered journal events attributed with the existing client origin. A client can post without a control grant, and posting has no upstream effect. Running-session subscriptions route direct messages by participant number and exclude the sender of a broadcast, both in live delivery and catch-up. Routing advances past skipped positions without emitting gaps. Explicit history reads and replay of saved sessions expose the original records. A reply reference is a positive sequence in the current session and may refer to a record no longer available in history.
