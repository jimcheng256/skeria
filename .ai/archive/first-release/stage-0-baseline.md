# Stage 0 baseline

Approved · 2026-12-19 · [Fixture](stage-0-fixture.md) · [Decisions](../../decisions.md) · [Workplan](workplan.md)

Findings come from read-only inspection of knit `85f046b`, loupe `b252691`, atelier `2e116bf` and Atlantis `7d12ae9`. Their test suites were not run. These projects are evidence only; Skeria's plans take precedence.

## Reference inventory

| Source | Useful to Skeria | Limits |
| --- | --- | --- |
| knit `src/telnet.ts` and its tests | An incremental tokenizer, independent local and remote option state, and expected replies. Tests cover every split point, bytewise input, crossed negotiation, malformed and oversized subnegotiation. | Uses Node `Buffer`. One class mixes tokenizing, option policy and a downstream server role. |
| knit `test/controlled-clock.ts`, `test/captured-telnet-server.ts` | Patterns for an injected clock and a loopback server that replays timed reads. | Built on `node:net` and `node:timers`. |
| knit `test/fixtures/last-outpost-*-wire.json` | Raw reads with timings, Telnet bytes intact: 5 reads for `whoami`, 219 for `baudtest`. Address fields are redacted. | Login screens only, no gameplay. No outbound bytes. |
| knit JSONL v1 | Typed transcript, input and diagnostic records. | No sequence, date, session or connection ID. Telnet bytes are absent, and negotiation appears only as diagnostic prose. An input record means submitted, not written. |
| loupe `lostsouls-2026-11-13.jsonl` | 771 ordered gameplay records, including 48 inputs. | Real play, not anonymized. Cannot rebuild wire bytes or read boundaries. |
| loupe framers | LF framing with a byte limit applied before JSON parsing. | Offline files only. |
| Atlantis `Prototypes/SessionSpike/Scenarios/prompts.json` | A synthetic case with unsignalled prompts, a split character and a disconnect mid-line. | Expects game-specific prompt detection, which belongs in an observer. |
| atelier record proposal | Contiguous sequences per run, timestamps with UTC offset, gap records, and control changes as records. | A proposal for knit. Its bus and blackboard are outside Skeria's kernel. |

Skeria needs no importer for knit logs in the first release. Stage 3 can read the Last Outpost tapes as extra parser input. Decide then whether to copy them in. Do not copy the Lost Souls captures.

## Deliberate changes from knit

- Byte boundaries use `Uint8Array`, with no `Buffer` or `node:` imports in the kernel.
- The tokenizer, option state and text decoding are separate layers.
- The kernel has no prompt timer. Knit publishes likely prompts after 200 ms and other partial text after 1 s; Skeria publishes partial text at once.
- A journal failure reports a gap. Knit disables the affected log format for the rest of the session.
- All upstream input needs the writer grant. Knit's operator can send without it.
- There is no downstream Telnet server.

## What the recordings show

- **Neither recorded world sent GA or EOR.** Last Outpost offered EOR, but its login tapes contain no markers. Lost Souls refused EOR. With the agreed prompt rule, expect few or no `prompt` events from such worlds, so observers must infer prompts from text.
- **ECHO may cover more than passwords.** Last Outpost enabled ECHO before the name prompt and did not disable it in the recorded logins. Any input during that time has no body in history, so a mapper could miss movement commands if it persists into play. Lost Souls enabled and later disabled it. This is an accepted limit of the ECHO rule.
- **Servers open with many offers.** Last Outpost sent `WILL` 1, 3, 25, 70, 42 and 201, and `DO` 24, 31 and 39. Refusing unknown options quietly and without loops matters from the first connection.

## Initial protocol scope

The kernel sends no negotiation of its own at first; it only answers. Since stage 9 it announces its options when it connects.

| Option | Server offers (`WILL`) | Server asks (`DO`) |
| --- | --- | --- |
| ECHO (1) | Accept with `DO` | Refuse with `WONT` |
| SGA (3) | Refuse with `DONT`, so the server may still send GA | Accept with `WILL`; Skeria never sends GA |
| EOR (25) | Accept with `DO` | Refuse with `WONT` |
| All others | Refuse with `DONT` | Refuse with `WONT` |

GA produces a prompt whenever it arrives. EOR produces one only while enabled. Text is UTF-8, with invalid bytes replaced by U+FFFD. BINARY and compression are refused. [Stage 9](stage-9-optional-protocols.md) added NAWS, TTYPE, CHARSET and GMCP.

First limits, taken from knit where it has one: 64 KiB of subnegotiation payload, 4 KiB per command, 64 KiB of queued upstream writes, and 10 s to connect. If the server stops reading and the write queue fills, close the connection and report it.

## Targets and measurement

Reference machine: Intel i9-9880H, 16 GB, macOS 26.7.4, x86_64. Runtime: `tjs` 26.11.0.

Measured on this machine: the `tjs` binary is 6,402,208 bytes. A trivial script built with `tjs compile` is 6,402,403 bytes and peaks at 4.7 MB resident. This shows only that compiling works for a trivial script.

The targets below are agreed. [Stage 8](stage-8-independent-clients.md#measurements) has the results. All are met.

| Measure | Target | Method |
| --- | --- | --- |
| Server byte to client event | p50 2 ms, p99 10 ms | Loopback, 1,000 single-line messages at 20 per second, two clients attached |
| Client command to server byte | p50 2 ms, p99 10 ms | Same run, 1,000 commands |
| Either latency with one client suspended | p99 10 ms | Same run, with one client stopped until its queue overflows |
| Queue per client | 1 MiB maximum | Peak queued bytes reported by the kernel |
| Resident memory, idle | 32 MB | Maximum over 60 s, connected with two clients |
| Resident memory, under load | 64 MB | One hour of traffic at 50 events per second, with one client suspended |
| Catch-up | 10,000 events in 1 s | Time from subscribe to the last replayed event, about 100 bytes of text each |
| Journal recovery | 100 MB in 5 s | Time from start to ready, with a truncated final record |
| Executable size | 8 MB | File size of the packaged kernel |

Run each measurement five times against the packaged executable. Report the median run and the worst. Use one monotonic clock in the test driver, which acts as both the server and the clients.

## Exit status

The inventory is complete. The user approved the fixture, protocol scope and targets on 2026-12-19. Stage 0 is done.
