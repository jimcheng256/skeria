# Stage 0 synthetic session

Approved · 2026-12-19 · [Baseline](stage-0-baseline.md) · [Workplan](workplan.md)

A made-up login and short walk against a local scripted server. It contains no real credentials. The protocol scope is the one in the [baseline](stage-0-baseline.md#initial-protocol-scope).

## Dialogue

`S` rows are separate server writes. `K` rows are automatic kernel replies. `C` rows are client commands. Run the rows in order: the server waits for each `K` or `C` row's exact bytes, and a client sends only after the preceding server text or prompt has been published.

| Step | Bytes (hex) | Meaning |
| --- | --- | --- |
| S1 | `57 65 6c 63 6f 6d 65 20 74 6f 20 46 69 78 74 75 72 65 2e 0d 0a` | `Welcome to Fixture.` CRLF |
| S2 | `ff fb 19 ff fb 03 ff fd 1f ff fb c9` | WILL EOR, WILL SGA, DO NAWS, WILL GMCP |
| K1 | `ff fd 19 ff fe 03 ff fc 1f ff fe c9` | DO EOR, DONT SGA, WONT NAWS, DONT GMCP |
| S3 | `4e 61 6d 65 3a 20` | `Name: ` with no prompt signal |
| C1 | `74 65 73 74 65 72 0d 0a` | `tester` |
| S4 | `50 61 73 73 77 6f 72 64 3a 20 ff fb 01 ff f9` | `Password: `, WILL ECHO, GA |
| K2 | `ff fd 01` | DO ECHO |
| C2 | `73 79 6e 74 68 65 74 69 63 2d 70 61 73 73 0d 0a` | `synthetic-pass` |
| S5 | `ff fc 01 0d 0a 43 61 66 c3` | WONT ECHO, CRLF, `Caf` and half of `é` |
| K3 | `ff fe 01` | DONT ECHO |
| S6 | `a9 20 53 71 75 61 72 65 0d 0a 3e 20 ff ef` | Rest of `é`, ` Square` CRLF, `> `, EOR |
| C3 | `6e 6f 72 74 68 0d 0a` | `north` |
| S7 | `41 20 63 72 6f 77 20 63 61 77 73 2e 0d 0a` | Unsolicited `A crow caws.` CRLF |
| S8 | `1b 5b 33 32 6d 4e 6f 72 74 68 20 52 6f 61 64 1b 5b 30 6d 0d 0a 3e 20 ff ef` | Green `North Road`, reset, CRLF, `> `, EOR |
| C4 | `6c 6f 6f 6b 0d 0a` | `look` |
| S9 | `4e 6f 72 74 68 20 52 6f` | `North Ro`, then the server closes |

The upstream byte stream must equal `K1 C1 K2 C2 K3 C3 C4` exactly.

## Expected events

Merge adjacent text events before comparing. Text event boundaries depend on socket reads and carry no meaning. Text is shown as JSON strings, with CRLF normalized to `\n` and terminal styling kept. Every event belongs to connection generation 1.

| # | Kind | Payload |
| --- | --- | --- |
| 1 | connection | `"open"` |
| 2 | text | `"Welcome to Fixture.\n"` |
| 3 | option | `"remote EOR on"` |
| 4 | text | `"Name: "` |
| 5 | input | `"tester"` |
| 6 | text | `"Password: "` |
| 7 | option | `"remote ECHO on"` |
| 8 | prompt | `"ga"` |
| 9 | input | body omitted |
| 10 | option | `"remote ECHO off"` |
| 11 | text | `"\nCafé Square\n> "` |
| 12 | prompt | `"eor"` |
| 13 | input | `"north"` |
| 14 | text | `"A crow caws.\n\u001b[32mNorth Road\u001b[0m\n> "` |
| 15 | prompt | `"eor"` |
| 16 | input | `"look"` |
| 17 | text | `"North Ro"` |
| 18 | connection | `"closed by server"` |

Numbers are positions in this merged list, not sequence numbers.

- **Event 4 has no prompt after it.** `Name: ` carries no signal, so it stays text. It must still be published without waiting for more data.
- **Event 9 is recorded without its body.** The server still receives C2 in full. The string `synthetic-pass` must not appear in any event or journal record.
- **Event 14 includes unsolicited text.** The kernel does not say which lines answered `north`.
- **Refused options produce no transcript event.**

## Replay pass

1. After event 18, subscribe from the beginning. Expect the same 18 events, marked as replayed.
2. Resume from the sequence of event 8. Expect events 9 to 18.
3. Resume from the sequence of event 18. Expect nothing.
4. In all three passes, write zero bytes upstream and open no connection.

## Separate parser cases

Keep these out of the dialogue so each failure points to one cause. Each must give the same result at every split point.

| Input (hex) | Expected |
| --- | --- |
| `61 ff ff 62` | `a`, U+FFFD, `b`: an escaped IAC is data, and 0xFF is invalid UTF-8 |
| `61 ff ef 62` with EOR off | `ab`, no prompt |
| `ff fb 19 ff fb 19` | One DO EOR reply and one option event |
| `61 ff fa c9 78 ff ff ff f0 62` | `ab`; the subnegotiation is dropped |
| `61 0d 00 62` | `a`, CR, `b` |
| `61 ff` then close | `a`, a truncated-control diagnostic, closed |
| `61 c3` then close | `a`, U+FFFD, closed |

## Verification

A throwaway script checked the dialogue at every two-way split of the server bytes between client commands, and bytewise. Replies, upstream bytes and merged events matched the tables each time. It also checked the parser cases at every split. This checks that the specification is consistent. It does not test Skeria code or the replay pass.
