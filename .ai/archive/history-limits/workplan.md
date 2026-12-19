# Workplan: limits on saved history and logs

Complete, archived 2026-12-19 · [Overview](../../overview.md) · [Architecture](../../architecture.md) · [Decisions](../../decisions.md)

## Commits

| Stage | Commits |
| --- | --- |
| Plan | `dd0101b` |
| 1. See and remove sessions | `98a3122` |
| 2. Remove by age or total size | `32f7764` |
| 3. Logs and a full disk | `4c77d68` |

## Goal

The user can see how much space saved sessions take and remove them safely. Skeria's files do not grow without a way to limit them, and a full disk never ends a game.

## What was found before the work

- **History grows slowly.** In the 13 sessions saved so far, an event takes about 200 bytes, or about 1 KB when most text is in true color. At an assumed 100 lines a minute, plain text takes about 1.2 MB an hour, so 1 GB holds over 800 hours.
- **Logs grow very slowly.** A normal session adds about five short lines. Each session name has one log, which is appended to forever.
- **Nothing helps with removal.** The documentation says to delete the session's folder by hand while it is not running. `ske list --all` shows no sizes, and nothing stops the removal of a running session.
- **Flushing already happens.** Events are handed to macOS as they arrive, not when memory fills. If the kernel crashes, only what was not yet written is lost. A power failure can lose more.
- **A full disk is mostly handled.** The game goes on, the status reports the problem, saving is retried every 5 seconds, and lost events are marked by a gap. This was tested with simulated failures, but not yet with a disk that is really full.

## Agreed decisions

1. **Nothing is removed unless the user asks.** Once there is a configuration file, users may set their own policy for removing sessions and rotating logs. It should use the same code as the commands below.
2. **Whole sessions only.** The start of a session is never trimmed to make room for the rest. Separate tools can then rely on a saved session being complete, apart from marked gaps, when they review it or turn it into plain text, ANSI text or HTML.
3. **No forced flush to the physical disk.** A power failure may lose the last moments, as now.
4. **A session being recorded cannot be removed.** The kernel holds a lock in the session's folder while it records. This works for any `--history` folder and after a crash, because macOS releases the lock when the process ends.
5. **Naming a session removes it at once; selecting by a rule only lists.** `ske remove` deletes what it is given. `ske prune` shows what it would delete, and needs `--delete` to do it.
6. **Logs are limited by size, and old lines may be lost.** They are for debugging and are not play history. When a kernel starts and its log is over 1 MB, the log becomes `NAME.log.old`, replacing any earlier one. The limit is a constant.

## Proposed design

- **An interrupted removal leaves no half session.** The folder is first renamed so that it no longer counts as a session, then deleted. The next removal finishes any that were interrupted.
- **Removal goes through the storage interface,** so that another format, such as SQLite, can do it in its own way.

## Stages

Each stage is left uncommitted for review.

### 1. See and remove sessions

- `ske list --all` also shows each session's size, and a total at the end. With `--json`, each session has `bytes`.
- `ske remove SESSION...` removes the sessions named. It checks them all first, and removes none if any is unknown or being recorded.
- Add the recording lock to the storage interface, with `size` and `claim`. A claim is the sole right to a session that nobody is recording, and only its holder can remove the session.

**Exit**: tests cover a running session, an unknown ID, a kernel that crashed, a removal interrupted at each step, two removals at once, and damaged sessions.

### 2. Remove by age or total size

- `ske prune --older-than 90d` selects sessions that started longer ago than that.
- `ske prune --keep 1G` selects the oldest sessions until the rest fit. Sessions being recorded count towards the total but are never selected.
- It only lists what it would remove. Adding `--delete` removes it. Without a rule, it explains what is missing.

**Exit**: tests cover the exact limits, sessions without a readable date (never selected by age), both options together, and a running session larger than the limit.

### 3. Logs and a full disk

- Limit logs as in decision 6.
- Test with a small disk image that really fills up: before the session starts, during play, and with space freed again. Fix whatever this shows.

**Exit**: the game goes on in every case, the user is told, and the saved history replays with its gaps marked.

**What the real disk showed.** The simulated failures had missed three things, all now fixed:

- Skeria reported `no such file or directory` instead of a full disk, because of how the runtime makes nested folders.
- `ske stop` did not say that the end of a session was lost. The `bye` message now counts the events, and every command that ends or follows a session shows it.
- Such a session replayed as if it were complete. `ske replay` now says when the saved history ends before the session did.

With sockets and logs on a full disk, a new session is refused with the reason, because it cannot make its files. One that is running goes on.

## Left out

Automatic removal, settings in a file and compression, which has a [draft design](../../history-compression.md) of its own. Tools that export sessions are separate programs. They can already read one with `ske replay SESSION --json`, without knowing the format on disk.
