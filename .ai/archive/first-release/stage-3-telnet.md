# Stage 3 Telnet protocol

Approved · 2026-12-19, with the text filters revised the same day during stage 4 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · [Fixture](stage-0-fixture.md)

## What exists

All of it is in `src/telnet/` and uses no runtime-specific API.

| File | Role |
| --- | --- |
| `tokenizer.ts` | Splits bytes into data, commands, negotiation and subnegotiation |
| `options.ts` | Tracks each side of each option and decides the answer |
| `utf8.ts` | Turns bytes into whole code points |
| `newlines.ts` | Normalizes line endings |
| `protocol.ts` | Runs the filters in order and publishes text, prompt, option, reply and diagnostic calls in stream order. Also encodes outgoing commands |

`TelnetProtocol` covers one connection. Create a new one for each generation.

## Filter chain

Server input passes through a fixed sequence of state machines. Each one holds back only what it cannot settle yet, so a unit split between reads is complete before the next filter sees it.

| Order | Filter | Holds back |
| --- | --- | --- |
| 1 | Telnet controls, `tokenizer.ts` | An unfinished command or subnegotiation, up to 64 KiB |
| 2 | UTF-8, `utf8.ts` | An unfinished character, up to three bytes |
| 3 | Escape sequences, added in [stage 6](stage-6-read-only-service.md#escape-sequences-and-style) | An unfinished sequence, up to 4,096 characters |
| 4 | Line endings, `newlines.ts` | A final CR |
| 5 | Lines, `src/session/lines.ts` | The unfinished line, published live as the tail |

Decompression, if added in stage 9, goes ahead of Telnet.

Atlantis has the same structure: compression, Telnet, multibyte, then ANSI, each with its own holdover. Its multibyte filter holds every non-ASCII byte at the end of a read, even a complete character. Skeria decides byte by byte and releases a character with its last byte.

UTF-8 is the only encoding. The filter does not use the runtime's `TextDecoder`, because the one in txiki.js 26.11.0 has a bug. `e2 82 c3 a9` gives two U+FFFD instead of U+FFFD and `é`. In `src/text-coding.c`, the error path resets `bytes_needed` but not `bytes_seen`. When streaming, one character cut short after its second or third byte can therefore corrupt all later non-ASCII text. A model of that code matches the runtime on 65,536 sequences, and matches Node on all of them once the reset is added. On 2026-12-19 the file was the same on `master`, and a search of the issue tracker found no report.

## Invariants

1. **Read boundaries change nothing except where text is divided.**
2. **The kernel only answers negotiation.** It stays silent when a message asks for the state already in force, which prevents loops.
3. **A reply is handed over before the option event it belongs to, and before every later event.** An automatic answer therefore goes out before a command that reacts to a later event. Text that came just before the negotiation may be published after the reply.
4. **Text is published at the end of every read.** Only an unfinished character and a final CR are held back.
5. **Prompts need a signal:** GA at any time, or EOR while it is on.
6. **Bad input cannot stop the session.** Subnegotiation is limited to 64 KiB. If its end marker is missing, the next Telnet command ends it.

## Choices worth knowing

- CR LF becomes `\n` and CR NUL becomes `\r`. A lone LF or CR is kept as it is.
- A Telnet control between CR and LF, or inside a character, does not damage either. The completed text appears after that control's event.
- Invalid UTF-8 becomes U+FFFD. Servers that send Latin-1 or another encoding will show these.
- Commands containing a line break are rejected. A client splits pasted text itself.

## Evidence

- The synthetic session gives the specified events and replies at every two-way split, bytewise, and in 500 seeded random divisions. It also plays over a real socket with the protocol producing its own replies.
- 1,500 seeded streams of mostly Telnet control bytes never throw and read the same whole or in pieces.
- Knit's two Last Outpost login tapes, read in place, decode without replacement characters or diagnostics. The shorter one was cut at every position and the longer at every seventh. Both contain no prompt signal.
- Fourteen deliberate faults were tried one at a time. Thirteen were caught at once. The other, payload unescaping, led to a new test that catches it.
- The UTF-8 filter matches Node's standard decoder for all 1,112,064 code points, bytewise, and for every four-byte combination of 24 boundary values, whole and bytewise.
- The UTF-8 filter was rewritten in stage 5 to copy runs of ASCII at once. It ran at about 4 MiB/s on text dense with accents and emoji, and faster on plain text.

## Options evaluated and left off

Agreed: keep all of these refused for the first release. None is needed for the overview scenario. They are the likely next work after it, as [stage 9](workplan.md#9-add-optional-protocols).

| Option | Value | Why wait |
| --- | --- | --- |
| GMCP | Structured room and character data for observers. Both recorded worlds offer it. | The first to add. Someone must choose which packages to request, so it needs a client-facing design. |
| CHARSET | Asks for UTF-8 where a server would send something else | No recorded world shows the need. |
| TTYPE | May unlock color or UTF-8 on some servers | Needs an honest terminal description, though the kernel has no terminal. |
| NAWS | Lets the server wrap to a width | Several clients can have different widths. |
| MCCP2 | Saves bandwidth | Adds a decompression layer and a new failure mode for little gain. |

## Not covered

- Any live server. How real worlds react to these refusals is unknown.
- Character sets other than UTF-8.

## Next

Stage 4: the session record. It adds sequence numbers, times, direction and input events, with the body omitted under ECHO, plus an in-memory journal and replay.
