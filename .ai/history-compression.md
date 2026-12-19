# Compressing saved history

Draft, 2026-12-19. The user prefers this design for later. It is not part of the [current workplan](workplan.md), and nothing here is approved to build.

## Design

After a session ends, its history files become one file that ordinary tools can read, such as `history.jsonl.gz`.

```
[index] [events 1–2000] [events 2001–4000] [events 4001–6000] …
```

- Each part is a complete gzip stream of its own. Joined together they are still one valid gzip file.
- The index is one line of JSON. For each segment it gives the number of the first event, and the offset and length of the compressed bytes. It also gives the length of the plain text.
- Offsets count from the end of the index, because the index cannot easily contain its own compressed size. The index ends at the size of the file less the total size of the segments.
- Replay reads the index, then decompresses one segment at a time. Beginning after event N decompresses at most about 1 MB to reach it, however long the session is.

A session that is running keeps its plain files of 1 MB, so that a crash damages at most the last line. Compression begins only when nothing holds the session's recording lock. The new file is read back and checked before the plain ones are deleted.

The change stays behind the storage interface. `ske replay` and the client protocol do not change, so tools that use them are not affected.

## What was tested

Tried with txiki.js 26.11.0 on macOS, with copies of 511 KB of saved history and data made from it. That history was repetitive, so expect a lower ratio from real play.

- txiki.js has only DEFLATE built in: `gzip`, `deflate` and `deflate-raw`.
- Gzip made the history about 10 times smaller.
- Decompression is streamed. With 102 MB of text, the first output came after 5 ms, all of it took 0.47 s, and memory stayed at about 10 MB. A slow reader paused the reading of the file.
- With the design above and 5 MB in five segments, reading only the last took 7 ms and read 102 KB of 488 KB. `gzip -t`, `gzcat` and `zgrep` read the whole file correctly.

## What to watch for

- **`DecompressionStream` stops at the end of the first gzip stream** and ignores the rest without an error. It must be given one segment at a time. The standard asks for an error there, so a later runtime may behave differently.
- **A file that was cut short gives no error.** Compare the length of each segment with the index.
- **Pieces can be large.** 64 KB of input gave up to 738 KB of output at once. Read in smaller pieces.
- **The name must end in `.gz`,** because `rg -z` recognizes compressed files by name.
- **Searches see the index** as one more line. `"kind":"index"` identifies it.

## Not tested

- Finding the end of the index from the size of the file. The trial took it from the writing step.
- `rg -z` and `lnav`, which were not installed.

## Alternatives rejected

- **`tar.gz`:** `zgrep` reports only that a binary file matches, txiki.js has no support for tar, and there is no quick way to a later event.
- **One continuous gzip stream:** an index cannot help, because each part depends on the data before it.
- **One gzip file for each history file:** this works, but leaves many files to search, copy or share.
