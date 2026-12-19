# Stage 4 session record

Approved · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · [Fixture](stage-0-fixture.md)

## What exists

- `src/session/event.ts` defines the version 1 record.
- `src/session/session.ts` joins the connection to the Telnet protocol and numbers everything that happens.
- `src/session/lines.ts` assembles decoded text into whole lines.
- `src/session/journal.ts` keeps recent events in memory and replays them.

## The record

Every event carries `v`, `session`, `seq`, `time` and `generation`, plus a kind:

| Kind | Meaning | Origin |
| --- | --- | --- |
| `connection` | `open`, or `closed` with a cause. Includes host and port | Kernel |
| `line` | One whole line of server output and what ended it | Server |
| `option` | A Telnet option turned on or off | Server |
| `input` | A command queued for sending, or `omitted: "echo"` in place of its text | Client |
| `input-failed` | The earlier input with this number was `discarded` or `uncertain` | Kernel |
| `diagnostic` | Something was dropped or malformed | Kernel |

The kind implies the direction, so there is no separate direction field. Journal gaps joined in stage 5, and `control` events in [stage 7](stage-7-controlled-input.md).

## Lines and the tail

Server output enters the history only as whole lines. The text after the last line is the tail. It is published live after each read that changes it, each tail replacing the last. It has no sequence number and is not in the history. A `line` event ends it. Since stage 6 it also has a `time`, when the line began, and a `revision`, which rises with every change during a connection.

| Ending | Cause |
| --- | --- |
| `newline` | The server ended the line |
| `ga`, `eor` | The server marked a prompt. With no tail, this is an empty line, which still says the server is waiting |
| `committed` | A client recognized the tail as a prompt. Added in stage 7 |
| `closed` | The connection ended partway through the line |
| `limit` | The line passed 65,536 UTF-16 units. The next line continues it |

This follows Atlantis's current journal design, which also keeps the unfinished line outside an immutable history. Knit likewise ends a pending line at a prompt mark or the end of the session. There are four deliberate differences:

- Both also end the line when the player sends a command. Skeria never does, so a command cannot divide a line.
- Atlantis drops one newline after a prompt or input. Skeria keeps it as an empty line, so nothing the server sent is lost.
- Atlantis ignores a prompt mark with no text. Skeria records it.
- Knit treats a lone CR as a line ending. Skeria keeps a CR inside a line and drops any at its edges, which covers servers that send LF CR.

**Time.** A line's `time` is when its first byte arrived after the previous newline or prompt mark, even if that byte was only part of a character. Telnet controls do not count, and neither does the CR of an LF CR ending. All bytes of one read share its time.

**Unmarked prompts.** A prompt with no mark stays in the tail until the server ends the line, so it is numbered after the answer to it. Its time is earlier, which shows what came first. If the server sends no newline after the answer, the next text continues the same line. The kernel does not guess. An observer can recognize such a prompt from the tail. From stage 7 it can also ask the kernel to commit it, which puts the prompt ahead of its answer; see [decision 18](../../decisions.md).

**Automation.** A script acts on whole lines, or on a tail that its own heuristic recognizes as a prompt.

An option change or diagnostic does not end the tail, so it can have a lower number than the line that was arriving.

## Invariants

1. **`seq` is contiguous from 1 within a session and continues across connections.** It alone decides order. `time` is UTC wall-clock time and can jump. A line can be dated earlier than events numbered before it.
2. **An input is recorded before its bytes are sent.** Anything the server says in response has a higher number. A higher number does not show that an event was caused by the input, or even that it arrived later.
3. **An input with no `input-failed` was accepted by the system,** as far as the record goes. After a crash, the last inputs are uncertain.
4. **Nothing crosses a connection.** Protocol state starts fresh, and the tail is recorded before `closed`.
5. **Replay cannot send.** The journal has no reference to the session or connection.
6. **A replay stops at the newest event when it began.** Events dropped before they are reached appear as an explicit gap.
7. **An entry never changes, and its session ID and sequence number name it for good.** Numbers are not reused after entries are dropped. `newSessionId` in `src/session/identity.ts` creates the session ID.
8. **Input under ECHO is recorded without its text.** The server still receives it.

## Choices worth knowing

- Attempts are recorded only by how they end. A failed one has `closed` with no `open`.
- A command is limited to 4 KiB on the wire, line ending included. A refused command leaves no event.
- A command sent while disconnected is refused, not queued.
- The memory limit is the constant `historyMemoryBytes`, 4 MiB, estimated from text length. With short events, actual use was about 9 MB.
- Since stage 6, a line's text has no escape sequences. Its style and the original sequences are stored beside it, and a color still in force from an earlier line is included. See [stage 6](stage-6-read-only-service.md#escape-sequences-and-style).

## Evidence

- The synthetic session gives exactly the 18 specified events, with nothing merged, at every two-way split and bytewise. It gives the same over a real socket. The synthetic password reaches the server and is absent from the record.
- Knit's two Last Outpost login tapes, read in place, give the same lines whole, bytewise and at every cut tried. In the longer one, 207 of 219 reads ended partway through a line, and the result was 117 whole lines. That server sends the test text deliberately slowly.
- 200 commands interleaved with 200 unsolicited lines gave one unbroken sequence, with each response after its command.
- 100 full replays during live play wrote nothing to the server and opened no connection.
- Appending took about 11 µs for short events, and replaying 14,000 took about 20 ms, in one informal run before lines were introduced.
- Deliberate faults were tried one at a time in the journal, the session and the line assembly. Several first went unnoticed and led to new tests. The tests now catch all of them but one, which disables reclaiming empty array slots and affects memory only.

## Next

Stage 5: an append-only journal on disk, with recovery, rotation and an explicit failure policy.
