# Stage 5 durable history

Approved · 2026-12-19 · [Decisions](../../decisions.md) · [Workplan](workplan.md) · [Stage 4](stage-4-session-record.md)

## What exists

| File | Role |
| --- | --- |
| `src/storage/store.ts` | The format-neutral interface: create, list and read sessions |
| `src/storage/jsonl.ts` | The text format behind it |
| `src/storage/recorder.ts` | Copies memory to storage, retries, and reports health. Knows nothing of formats |
| `src/storage/history.ts` | The running session's history, read from memory and storage as one |
| `src/storage/files.ts`, `src/runtime/files.ts` | The file operations needed, and their txiki.js version |
| `src/runtime/locations.ts` | Works out the XDG locations in [decision 21](../../decisions.md). Creates nothing |
| `src/session/identity.ts` | Creates UUIDv7 session IDs |

No kernel program connects these to a live session yet. That comes with the local service in stage 6.

## Text format

Each session has a directory named by its ID. It holds files named by the first sequence number in them, such as `000000000001.jsonl`. A file starts with a header line giving the format version, session ID, friendly name and start time. Every other line is an event exactly as in stage 4, or `{"session":…,"kind":"gap","from":…,"to":…}`.

A file that reaches 1 MiB (`historyFileBytes`) is followed by another. Files and directories are readable only by their owner.

## How recording works

The recorder is a cursor over the in-memory history, not a second queue. Whatever has not been written is still in memory, so one limit, `historyMemoryBytes`, bounds both. Writing starts as soon as an event is recorded, and events that arrive during a write go together in the next one.

| State | Meaning |
| --- | --- |
| Recorded | In memory with its final number. Clients may see it |
| Written | Handed to macOS. Survives a crash of the kernel, but perhaps not a power failure |

Nothing asks macOS to flush to the physical disk. That remains a [future concern](../../decisions.md#future-concerns).

## When storage fails

1. Play goes on. Health becomes `degraded`, with the reason. A write that takes over 5 seconds counts too.
2. The failed write is undone, so no partial record stays in the file. If it cannot be undone yet, that happens before the next write.
3. The recorder tries again every 5 seconds, however many events arrive.
4. When storage works again, everything still in memory is written. Events that had already left memory become one gap with exact numbers, and health counts them as lost.

Storage that fails from the start behaves the same way. Closing makes one last attempt, waits at most 5 seconds and says whether everything was written.

Health is a live status, not an event, because the history may be what is broken. Stage 6 should send it to clients.

## Reading

A reader gets events in order, with a gap wherever something cannot be returned:

| Reason | Meaning |
| --- | --- |
| `not-recorded` | Storage was failing, and memory moved on |
| `damaged` | It should be there but cannot be read, or its file is missing |
| `truncated` | The last record was cut short, as a crash can do |

- Damage is confined to its own line. The next readable line shows how many events were lost. At the end of a session only the number of unreadable lines shows it.
- Invalid UTF-8 counts as damage, so altered text is not passed off as original.
- An unknown format version is refused.
- Damaged files are never repaired or changed.

Starting does not read earlier sessions. Each run has a new ID and refuses a directory that already exists, so it cannot add to or reuse an earlier session's history.

## Evidence

- A file cut at every possible length returns all whole events and reports the cut.
- Three runs killed with `SIGKILL` kept every event they had confirmed. Each restart had its own session.
- On a real 2 MB disk image that filled up, 801 of 3,000 events were stored and readable. Once space was freed, all 3,000 were, with none lost.
- Failures of directory creation, writing and undoing, a full disk and a hung write are tested with an in-memory file system.
- The synthetic session reads back from storage as the same events.
- Faults were introduced one at a time. Those that went unnoticed were either harmless or led to a new test.

One informal run on this machine, with 105 MB of history in one session (450,000 events of about 230 bytes):

| Measure | Result |
| --- | --- |
| Recording | About 98,000 events per second |
| Longest time that recording one event held up the caller | 1.1 ms |
| From start to the first stored event, with that history present | 0.9 ms. The target was 5 s |
| Last 100 events of the old session | 58 ms |
| Reading in full | About 27,000 events per second, so roughly 17 s for all of it |
| Peak process memory | 10 MB |

## Why not SQLite now

Text files meet the needs so far: lookup reads one file, and a damaged line loses one event. SQLite remains possible behind the same interface.

## Limits

- Damage that leaves a line valid, such as one letter changing to another, is not detected. There are no checksums.
- If the history directory is deleted while a session runs, writes to the open file still appear to succeed until the next file is started.
- Reading a session that another kernel is still writing may show its last record as truncated.
- There is no limit on disk use, and nothing is ever deleted.
- macOS limits a socket path to about 104 bytes. A long home or XDG path could exceed that, so stage 6 must check it and fail clearly.

## Next

Stage 6: the local service that gives clients read-only access to live and stored history, and recording health.
