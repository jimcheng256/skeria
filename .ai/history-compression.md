# Compressing saved history

Draft, 2026-12-19, revised 2026-12-22. The user prefers this design for later. Nothing here is approved to build. There is no urgency: all saved history came to 14.4 MB at the revision.

## Design

After a session ends, its history files become one file that ordinary tools can read, such as `history.jsonl.gz`.

```
[index] [000000000001.jsonl] [000000000904.jsonl] [000000001610.jsonl] …
```

- Each part is a complete gzip stream of its own. Joined together they are still one valid gzip file.
- Each plain file of about 1 MB becomes one segment, byte for byte. That needs no new way to divide events, and keeps damaged lines as they are.
- The index is one line of JSON. For each segment it gives the number of the first event, and the offset and length of the compressed bytes. It also gives the length of the plain text, and the session's name and start time, so that `ske list --all` decompresses no events.
- Offsets count from the end of the index, because the index cannot easily contain its own compressed size. The index ends at the size of the file less the total size of the segments.
- Replay reads the index, then decompresses one segment at a time. Beginning after event N decompresses at most about 1 MB to reach it, however long the session is.

A session that is running keeps its plain files of 1 MB, so that a crash damages at most the last line. Compression begins only when nothing holds the session's recording lock. The new file is written under a temporary name, read back and checked, then renamed. Only then are the plain ones deleted. If a crash leaves both, the renamed file is complete and is the one to read.

Begin with a command, such as `ske compress`. A kernel that compressed as it exited would take longer to stop, and would miss sessions that crashed. It could become automatic later.

The change stays behind the storage interface, `HistoryStore`. Most of the work is in `src/storage/jsonl.ts`. The file operations in `src/storage/files.ts` and `src/runtime/files.ts` need to read part of a file and to decompress. `ske replay` and the client protocol do not change, so tools that use them are not affected. Neither are the TUI, the bridge and the recording of a running session.

Sizes become compressed ones in `ske list --all`, `ske inspect` and `ske prune`, so `--keep 1G` keeps many more sessions. Scripts that read the `.jsonl` files directly need `gzcat` or `ske replay --json`.

## What was tested

### First trial, 2026-12-19

Tried with txiki.js 26.11.0 on macOS, with copies of 511 KB of saved history and data made from it. That history was repetitive test pages.

- txiki.js has only DEFLATE built in: `gzip`, `deflate` and `deflate-raw`.
- Gzip made the history about 10 times smaller.
- Decompression is streamed. With 102 MB of text, the first output came after 5 ms, all of it took 0.47 s, and memory stayed at about 10 MB. A slow reader paused the reading of the file.
- With 5 MB in five segments, reading only the last took 7 ms and read 102 KB of 488 KB. `gzip -t`, `gzcat` and `zgrep` read the whole file correctly.

### Replay of a real session, 2026-12-22

A copy of the largest saved session, 21,109 events in 13 files, was read by the real `JsonlStore` on txiki.js, with only the reading of files replaced. Each file was one segment. It went from 13.2 MB to 724 KB, 18.3 times smaller, in 0.2 s.

| Median time                  | Plain    | Gzip     |
| ---------------------------- | -------- | -------- |
| Replay the whole session     | 1,363 ms | 1,425 ms |
| Replay from the middle       | 618 ms   | 639 ms   |
| Read the last 100 events     | 59 ms    | 62 ms    |
| First event of a full replay | 0.7 ms   | 1.5 ms   |
| Read the bytes, no parsing   | 6 ms     | 56 ms    |

- Parsing takes nearly all the time, so compression makes a full replay about 5% slower.
- Both gave matching event counts and checksums, and `gzcat` returned the original bytes.
- Reading the last events takes about 60 ms either way, because a segment is parsed from its start. Smaller segments would help, but do not seem worth the complexity.
- The files were already in the system's cache, and the index was in memory rather than in the file.

## What to watch for

- **`DecompressionStream` stops at the end of the first gzip stream** and ignores the rest without an error. It must be given one segment at a time. The standard asks for an error there, so a later runtime may behave differently.
- **A file that was cut short gives no error.** Compare the length of each segment with the index.
- **Pieces can be large.** 64 KB of input gave up to 738 KB of output at once. Read in smaller pieces.
- **The name must end in `.gz`,** because `rg -z` recognizes compressed files by name.
- **A session may be read while it is compressed.** The reader lists the files first and opens them one at a time, so deleting the plain ones partway makes it fail. `ske remove` has the same race, but there the user meant to delete the session.
- **An older kernel shows a compressed session as empty,** without an error. Stop running sessions before upgrading.
- **Searches see the index** as one more line. `"kind":"index"` identifies it.

## Not tested

- A first read from disk, with nothing in the system's cache.
- Finding the end of the index from the size of the file. The trial took it from the writing step.
- `rg -z` and `lnav`, which were not installed.

## Alternatives rejected

- **Segments of 2,000 events,** as this draft first had: they would have to be divided anew, for no gain.
- **`tar.gz`:** `zgrep` reports only that a binary file matches, txiki.js has no support for tar, and there is no quick way to a later event.
- **One continuous gzip stream:** an index cannot help, because each part depends on the data before it.
- **One gzip file for each history file:** this works, but leaves many files to search, copy or share.
