# Stage 2: judge the segmenter

Done 2026-12-19. [Workplan](workplan.md)

**Use `unicode-segmenter` 0.17.3 for graphemes, and our own pattern for words.** Graphemes are the same as in Node in every case tried. Words differ only where Node uses a dictionary. `sh scripts/segmenter.sh` repeats the comparison.

Node 22.22.1 and the package both use Unicode 17, so no difference had to be excused.

## Graphemes

Compared with Node's `Intl.Segmenter`, with no differences:

- All 766 official Unicode 17 tests, which both also pass
- 15 lines with accents, box drawing, wide characters, emoji with joiners, flags, other scripts and damaged text
- 20,000 random strings of the code points that the official tests use
- Every code point in five places where it could join its neighbors

Our segmenter gives the same result in txiki.js as in Node, except that the last item was run only in Node. Pi TUI's width of every code point is the same in both runtimes, too. It depends on the Unicode tables of each engine.

## Words

They matter only for moving and deleting by word and for selecting by double click. Over 20 commands, such as `get all.coin 3.bag`, `don't`, `north-east`, `2.orc` and `hp:120/200`, our pattern gives the same words as Node, and the cursor stops in the same places.

The one difference is `市場へ行く`, which Node divides into three words. We keep it as one, as we would any Chinese, Japanese or Thai without spaces. That needs a dictionary and is not worth it here.

## Speed

Milliseconds in txiki.js, for text that Pi TUI has not seen before. Run `dist/segmenter-speed` after `sh scripts/build.sh segmenter-speed`.

| Line | Graphemes | Words | Width | Wrap at 100 |
| --- | --- | --- | --- | --- |
| 100 characters, plain | 0.10 | 0.36 | 0.01 | 0.02 |
| 100, wide characters | 0.09 | 0.35 | 0.15 | 0.30 |
| 100, emoji | 0.04 | 0.38 | 0.45 | 0.02 |
| 10,000, plain | 9.8 | 4.4 | 1.1 | 11 |
| 10,000, wide characters | 9.7 | 1.6 | 14 | 44 |
| 10,000, emoji | 4.9 | 4.5 | 44 | 59 |

Ordinary lines are no concern. A very long line can take several frames to wrap, so stage 3 should include some when it wraps in batches.
