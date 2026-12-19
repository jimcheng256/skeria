# Stage 9 optional protocols

Approved plan · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · [Stage 3](stage-3-telnet.md)

Decisions 28 to 33 are the user's. The user approved the rest of this plan on 2026-12-19.

**Progress:** Complete. 9a, 9b and the changes from the [first live test](#first-live-test) are committed.

## Scope

| Option | Plan |
| --- | --- |
| TTYPE (24), with MTTS | Accept the server's DO |
| CHARSET (42) | Accept the server's WILL or DO |
| NAWS (31) | Accept the server's DO, and report 100 × 24 |
| GMCP (201) | Ask for it with DO as soon as the connection opens, and accept the server's WILL at any time |
| MCCP2 (86) | Stay refused |

At first GMCP was the only option that Skeria raised itself. Since the [first live test](#first-live-test) it announces them all.

Two increments, each reviewed before it is committed: **9a** terminal type, character set and window size, then **9b** GMCP.

## One file for each option

Every option gets its own file, including the three that Skeria accepts already:

```text
src/telnet/
  negotiation.ts           on and off states, replies and loop prevention
  options/
    option.ts              the interface that every option implements
    index.ts               the list of supported options
    echo.ts
    suppress-go-ahead.ts
    end-of-record.ts
    terminal-type.ts       9a
    charset.ts             9a
    window-size.ts         9a
    gmcp.ts                9b
```

- **An option file holds everything about its option:** its number, which side may turn it on, whether to ask for it first, what to do when it turns on or off, how to read its subnegotiations and what to answer. Any state, such as the place in the terminal type cycle, lives there too, and is new for each connection.
- **`negotiation.ts` knows no option by name.** It refuses whatever is not in the list, and passes each subnegotiation to its option if that is on.
- **`protocol.ts` keeps the filter chain** and loses its option rules. What an option does is limited to a small set of actions: reply, report an event or report a diagnostic.
- **Options do not import each other.** Adding one takes a new file, its test and one line in the list. A new kind of event also needs a place in `src/session/event.ts`.
- Each option has its own test file, such as `test/txiki/test-charset.ts`, which the existing test script finds by itself.

9a begins by moving ECHO, SUPPRESS-GO-AHEAD and EOR into this layout with no change in behavior. The existing tests must pass unchanged before any new option is added. The current `src/telnet/options.ts` goes away.

## 9a. Describing ourselves

### One description, set before connecting

A single `ClientDescription` holds the client name, terminal type, MTTS flags, columns and rows. A default constant supplies every value. The kernel passes the description to `Session` before it connects, so a later configuration file only has to fill it in. There are no command-line options, and it cannot change during a connection.

### Terminal type

Follow Atlantis (`RDTelnetFilter.m`). Answer each SEND in turn, and never speak unasked:

1. `Skeria`
2. `xterm-256color`
3. `MTTS 269`
4. `MTTS 269` again, which marks the end of the list

The next SEND starts over, and so does a DONT. 269 is ANSI (1), UTF-8 (4), 256 colors (8) and true color (256). Skeria keeps all of these in its styled text. Whether they are displayed is up to each client.

### Character set

Follow Atlantis: answer the server's REQUEST, and send none. Choose UTF-8 wherever it appears in the list, otherwise US-ASCII, otherwise reject. Names ignore case, and the reply repeats the server's spelling. Skip the `[TTABLE]` marker and its version byte.

- Atlantis's third choice, the world's configured encoding, has no equivalent here.
- Decoding does not change, because ASCII is a subset of UTF-8. No new filter is needed. The filter rule in the [workplan](workplan.md#9-add-optional-protocols) applies once we accept another encoding.
- After US-ASCII is chosen, a command with other characters is refused with a clear error instead of being altered.
- Record the choice as an event, so that history explains the session.

### Window size

Send 100 columns and 24 rows, Knit's values, as soon as the server asks for the option. Double any 255 byte. No client's size changes it.

A game may wrap its text to this width, and those line breaks would be permanent in the history. Revisit this after the first pass.

### As built

- The kernel passes `defaultDescription` from `src/telnet/description.ts` to the session. A configuration file would replace it in `src/kernel/serve.ts`.
- What an option finds out, beyond being on or off, is listed in `src/telnet/options/reports.ts`. Character set is the first. GMCP messages will be the second.
- The character set also matches the common names `utf8`, `ascii` and `ANSI_X3.4-1968`. A choice is recorded only when it changes.
- The practice game asks for all three, and its `client` command shows the answers.
- Deliberate faults in 18 places were each caught by a test.

## 9b. GMCP

### Turning it on

Send `IAC DO GMCP` once, as the first bytes on every new connection. Until the server answers, the option is *requested*, a third state beside on and off:

| State | Server sends WILL | Server sends WONT |
| --- | --- | --- |
| Requested | Turn on, with no reply, because our DO was already sent | Off, with no reply and no event |
| Off | Turn on and reply DO | Nothing |
| On | Nothing | Turn off and reply DONT |

If both sides speak first, each takes the other's message as its answer, so nothing loops. A server that never answers leaves the option requested, and play is unaffected. Skeria never asks twice on one connection.

### Introducing ourselves

Each time GMCP turns on, send one message before anything else:

```text
Core.Hello {"client":"Skeria","version":"0.0.0"}
```

The name comes from `ClientDescription` and the version from `package.json`. The kernel sends this itself, so it needs no control. It is recorded as a sent message without a grant, after the event that says GMCP is on. Skeria sends no other GMCP message by itself.

### Receiving

Accept every message, whether or not anyone asked for its package. Each becomes one numbered event:

```json
{"kind":"gmcp","direction":"received","package":"Room.Info","data":"{\"num\":12}"}
```

- `package` is everything before the first space. `data` is the rest as text, exactly as sent, and is absent when there is none.
- The kernel does not parse the JSON or know any package. Invalid JSON is passed on as it is.
- A message in the middle of a line does not divide or end the line. It is numbered when it arrives, so it precedes that line.
- Clients can pick these events with `kinds`, as they do others. They are replayed like others too.
- The existing limit of 64 KiB per message stands. A longer one, one without a package name, or one sent before GMCP is on is dropped with a diagnostic event.

### Sending

A new `gmcp` request takes a grant, a package and optional data. It follows the rules for commands: control is required, the queue and size limits apply, a takeover discards what is still queued, and nothing is ever resent. It is refused while GMCP is off. It is recorded with `"direction":"sent"`, and without its data while the server has ECHO on.

There is no command-line form for now. Choosing packages automatically is also left for later, so a game that waits for `Core.Supports.Set` sends little until a client asks.

### What the program shows

- `ske play` shows nothing for a GMCP message, even in the middle of a line.
- `ske tail` and `ske replay` leave GMCP out of their normal view and include it with `--json`.
- `--last N` counts only what the view can show, so GMCP counts with `--json` and not otherwise. Otherwise a game that sends many could leave a returning player with an empty screen.

### As built

- The kernel does the counting for `--last N`, through a new `last` field in `subscribe`. It looks further and further back until it has enough events of the kinds asked for.
- A GMCP message that a client sends is limited to 4 KiB with its framing, as a command is. `input-failed` covers both.
- The memory that GMCP data takes counts toward the history limit, so a flood holds the game back as text does.
- The practice game sends `Room.Info`, and its `client` command shows the `Core.Hello` it received.

### Reads that end inside an option

The user met this problem in earlier tools, so it has tests of its own. `test/txiki/seams.ts` is one line and a prompt with every option turned on, used and turned off among them. The record and the replies must be the same when it is cut:

- at any two places, in the parser
- at any place by the kernel's own 4 KiB slices
- at any place, and at all of them, as packets sent to the built program 2 ms apart

Text before half an option is published at once. Removing any part of the state kept between reads makes these tests fail. Add each new option to the file.

## Effects on existing work

- **The stage 0 fixture changes.** Its server sends DO NAWS and WILL GMCP, and expects both to be refused. The reply K1 and the event list must change once for each increment. In 9b the dialogue also starts with Skeria's DO GMCP, and `Core.Hello` follows the server's WILL GMCP. No other row changes.
- **The kernel speaks first.** This replaces the rule in the [baseline](stage-0-baseline.md#initial-protocol-scope) that it only answers. Local test servers that compare every byte they receive must expect three more at the start.
- **A server that does not understand Telnet may take those three bytes as input.** They could spoil its first command. Check for this in the first live experiments.
- **Older builds cannot be assumed to read the new events.** Check what the history reader does with an unknown kind, and record the answer.
- `docs/client-protocol.md` gains the new events and the request. `docs/usage.md` says what Skeria tells a game about itself.
- The practice game learns to negotiate all four and to send `Room.Info`. The room observer keeps reading text, so that it still works with games without GMCP.

## Tests

All local, with no live server.

- Every negotiation and message split at each byte position, with identical events and replies.
- Each option turned on, off and on again, refused, and repeated without a reply loop.
- Terminal type: the full cycle, its restart, and a reset after DONT.
- Character set: UTF-8 anywhere in the list, ASCII only, neither, a translation table, and empty or broken requests.
- Window size: the default, another size given in code, and sizes that contain a 255 byte.
- Asking for GMCP: accepted, refused, never answered, and both sides speaking first. One `Core.Hello` each time it turns on, and none when it does not.
- GMCP: unknown packages, no data, invalid JSON and UTF-8, a 255 byte, mid-line arrival, the size limit, floods, and a suspended client.
- Sending GMCP: without control, after a takeover, under ECHO and while GMCP is off. Replay sends nothing.

**Exit** — All of these pass against the built program, and the earlier tests still pass with the fixture changes above.

## First live test

On 2026-12-19, with the user's approval, the built program made four short connections to a game. Each sent one test login and left. They led to these changes, which replace what the plan above says:

- **Every option is announced at the start,** as Knit does, in one write. Skeria also requests UTF-8 or US-ASCII itself once the server agrees to CHARSET.
- **`Core.Supports.Set` follows `Core.Hello`.** The game held back its login prompt for about 8 seconds and then complained that Skeria did not say what it supports. With the message, the prompt came in under a second. The packages are `Char 1` and `Room 1`, from `ClientDescription`.
- **Subnegotiations count from our offer, not only from the server's answer.** The game took an offer as settled and sent GMCP and a terminal type request before it agreed. Skeria dropped them.
- **GMCP is always kept,** even after a refusal.

The second connection ran the test page to its end: negotiation, UTF-8, colors and hyperlinks arrived intact. The third confirmed the terminal type fix: the game recognized Skeria and all four MTTS flags, and switched from 8 colors to true color. It was ended before the test page finished, because the page is sent slowly and was longer in true color. The fourth, with the same build and more time, ran the whole page in true color, with no diagnostics or damaged characters.

## Left for later

- Choosing GMCP packages at start or from configuration
- Window size and wrapping, including clients with different widths
- Encodings other than UTF-8 and US-ASCII
- MCCP2. It only saves bandwidth. In a quick check, the pinned runtime's `DecompressionStream` silently dropped the bytes after the end of a compressed stream, which could be game text.
