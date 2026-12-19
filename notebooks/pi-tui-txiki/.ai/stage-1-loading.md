# Stage 1: load it

Done 2026-12-19. [Workplan](workplan.md)

**Pi TUI's `TuiAltScreen`, `ScrollView` and `Editor` run in txiki.js 26.11.0 without changes to their source.** In a scripted session of 17 steps they wrote exactly the same bytes as in Node 22.22.1.

The session drew output with colors, wide characters and emoji, typed, deleted and moved by word, pasted, sent, recalled history, scrolled by key and wheel, took in output while typing and while scrolled back, selected and copied with the mouse, and resized both ways. It used a pretend terminal. Run it with `sh scripts/compare.sh`.

## What had to be replaced

| What | Used by | Stand-in |
| --- | --- | --- |
| `Intl.Segmenter` | `utils.js`, as it loads | `src/segmenter.ts`: `unicode-segmenter` for graphemes, a pattern for words |
| `process.env`, `platform`, `on`, `off`, `nextTick` | Several files | `src/setup.ts`. The events do nothing |
| Timers with `unref()` | `ScrollView`, selection, messages | `src/setup.ts` wraps the plain numbers of txiki.js |
| `child_process`, `os`, `path`, `url` | `terminal-image.js` | `src/stand-ins/node.ts`. They throw if called, and nothing called them |
| `perf_hooks` | `tui.js` | The same file, with the global `performance` |

Without any one of the first three, the session fails or differs. So does splitting by code point instead of by grapheme. That also shows that the comparison notices mistakes.

`Buffer` is not needed. Copying uses it, unless the `copySelection` option is given, as it is here.

## Cost

- The compiled program is 6.73 MB, of which 6.40 MB is an empty program. Pi TUI, the segmenter and the script add about 0.33 MB.
- Loading all of it takes about 4 ms more than an empty program, 20 ms against 16 ms.

## Notes for later stages

- Import the files under `dist/` one by one. The package's main file also loads Markdown, autocompletion and Node's terminal. The package does not promise to keep these paths.
- Pi TUI restores the terminal on Node's `exit` event, which never comes here. Our terminal has to do that itself, also after an error or a signal.
- After a resize while scrolled back, Pi TUI keeps the number of the top row and not the entry that was there. Stage 3 wants the entry.
- The word pattern is a first version. Stage 2 judges it.
