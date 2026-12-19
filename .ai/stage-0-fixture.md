# Stage 0 synthetic session

Approved · 2026-12-19 · [Baseline](stage-0-baseline.md) · [Workplan](workplan.md)

A made-up login and short walk against a local scripted server. It contains no real credentials. The protocol scope is the one in the [baseline](stage-0-baseline.md#initial-protocol-scope).

## Dialogue

`S` rows are separate server writes. `K` rows are automatic kernel replies. `C` rows are client commands. Run the rows in order: the server waits for each `K` or `C` row's exact bytes, and a client sends only after the preceding server text or prompt has been published.

| Step | Bytes (hex) | Meaning |
| --- | --- | --- |
| K0 | `ff fd c9` | DO GMCP, as soon as the connection opens |
| S1 | `57 65 6c 63 6f 6d 65 20 74 6f 20 46 69 78 74 75 72 65 2e 0d 0a` | `Welcome to Fixture.` CRLF |
| S2 | `ff fb 19 ff fb 03 ff fd 1f ff fb c9` | WILL EOR, WILL SGA, DO NAWS, WILL GMCP |
| K1 | `ff fd 19 ff fe 03 ff fb 1f ff fa 1f 00 64 00 18 ff f0 ff fa c9 43 6f 72 65 2e 48 65 6c 6c 6f 20 7b 22 63 6c 69 65 6e 74 22 3a 22 53 6b 65 72 69 61 22 2c 22 76 65 72 73 69 6f 6e 22 3a 22 30 2e 30 2e 30 22 7d ff f0` | DO EOR, DONT SGA, WILL NAWS, 100 × 24, `Core.Hello` with the version in `package.json` |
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

The upstream byte stream must equal `K0 K1 C1 K2 C2 K3 C3 C4` exactly.

## Expected events

Revised on 2026-12-19: history entries are whole lines, and the unfinished tail is not an entry. The original list held text fragments. The line `North Road` was revised again in stage 6, when escape sequences left the text. Stage 9 turned on NAWS, which changed K1 and added event 4. It also asks for GMCP, which added K0, changed K1 again and added events 5 and 6.

Compare the events exactly as recorded, with nothing merged. They must be identical wherever reads are split. Every event belongs to connection generation 1, and each number is also the sequence number.

| # | Kind | Ending | Payload |
| --- | --- | --- | --- |
| 1 | connection | | `"open"` |
| 2 | line | newline | `"Welcome to Fixture."` |
| 3 | option | | `"remote EOR on"` |
| 4 | option | | `"local NAWS on"` |
| 5 | option | | `"remote GMCP on"` |
| 6 | gmcp | | `Core.Hello`, sent |
| 7 | input | | `"tester"` |
| 8 | option | | `"remote ECHO on"` |
| 9 | line | ga | `"Name: Password: "` |
| 10 | input | | body omitted |
| 11 | option | | `"remote ECHO off"` |
| 12 | line | newline | `""` |
| 13 | line | newline | `"Café Square"` |
| 14 | line | eor | `"> "` |
| 15 | input | | `"north"` |
| 16 | line | newline | `"A crow caws."` |
| 17 | line | newline | `"North Road"`, green |
| 18 | line | eor | `"> "` |
| 19 | input | | `"look"` |
| 20 | line | closed | `"North Ro"` |
| 21 | connection | | `"closed by server"` |

- **Event 9 joins two prompts.** `Name: ` has no prompt mark and no newline follows it, so it stays the tail after `tester` is sent, and `Password: ` continues the same line. It is published as the tail at once. The line's time is when `Name: ` arrived, which is earlier than events 7 and 8.
- **Event 10 is recorded without its body.** The server still receives C2 in full. The string `synthetic-pass` must not appear in any event or journal record.
- **Event 12 is the line break the server sends after the hidden password.** It is kept as an empty line.
- **Event 16 is unsolicited text.** The kernel does not say which lines answered `north`.
- **Event 17 holds its styling beside the text.** A span covers characters 0 to 10 in palette color 2. Two `style` controls keep the sequences as sent, at positions 0 and 10.
- **Refused options produce no event.**

## Replay pass

1. After event 21, subscribe from the beginning. Expect the same 21 events, marked as replayed.
2. Resume from event 9. Expect events 10 to 21.
3. Resume from event 21. Expect nothing.
4. In all three passes, write zero bytes upstream and open no connection.

## Separate parser cases

Keep these out of the dialogue so each failure points to one cause. Each must give the same result at every split point.

Text below is what the protocol layer decodes, before lines are assembled.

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

Skeria's own tests now check this specification: `test/txiki/test-session.ts` for the record and replay, and `test/txiki/test-telnet.ts` for replies and the parser cases. Both cover every two-way split and bytewise delivery.
