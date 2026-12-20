# Spike: Pi TUI on txiki.js

**Finished 2026-12-19.** The [report](stage-5-report.md) recommends using Pi TUI, with an exact version, in a separate program. The plan stays here, with the code it describes.

| Stage | Commits |
| --- | --- |
| 1. [Load it](stage-1-loading.md) | `acfa3b6` |
| 2. [Judge the segmenter](stage-2-segmenter.md) | `c84fd87` |
| 3. [Find the right list](stage-3-lists.md) | `db4b545`, `534ee36` (an unfinished last line) |
| 4. [Use it by hand](stage-4-by-hand.md) | `346110e`, `c12f8cc` (what the user noticed) |
| 5. [Try a real session](stage-5-report.md) | `534ee36`, `47d4054` (the main documentation), `9169f00` and `860e257` (faults noticed by hand) |

## Questions

1. Can Pi TUI's `TuiAltScreen`, `ScrollView` and `Editor` run in txiki.js 26.11.0 without changing their source?
2. What should replace `Intl.Segmenter`, and how close to the real one is close enough?
3. Can a list of our own, inside or beside Pi TUI's `ScrollView`, keep up with a long MUD session?
4. If all of this works, is it good enough to build the main client on?

The result is an answer with evidence, not a client.

## What is known so far

From reading the published packages, and from two quick trials outside the repository.

- **The package is now `@earendil-works/pi-tui`,** 1.10.0, MIT. `@mariozechner/pi-tui` is deprecated and points to it. It asks for Node 22.19 or later.
- **The parts we want exist.** `TuiAltScreen` takes a layout of a `VStack` with a `ScrollView` above an `Editor`. It has mouse scrolling, search, text selection, and a label that returns to the newest output. `ScrollView` can follow the end.
- **Little of it needs Node.** These parts load 22 files. Two import Node modules: `terminal-image.js` (child processes, paths) and `tui.js` (`perf_hooks`). Both can be replaced while bundling. Some files also read `process` and `Buffer`, which txiki.js does not have.
- **The terminal is an interface.** Node's version is a separate file that these parts do not load. We would write one for txiki.js, which has raw mode, the terminal's size and `SIGWINCH`.
- **`Intl` is missing entirely.** `utils.js` creates two segmenters as it loads, one for graphemes and one for words. So the replacement must be in place first, or loading fails.
- **The two segmenters do different jobs.** Graphemes decide widths, wrapping and cursor movement, so errors damage the screen. Words are used only to move or delete by word and to select by double click, so errors are minor.

### How scrolling works now

`ScrollView` handles entries of different heights, and paints only the visible rows. It is not virtual:

- A container cannot tell which entry changed, so each update calls `render()` on every one. If anything changed, it copies all of the lines into a new array. The scroll area needs that array to know the total height.
- The stack around it first measures the natural height, which does the same work again. Giving the scroll area `basis: 0` avoids that.
- Scrolling alone reuses the last array, so it is fast at any length.

Pi TUI is made for a few large entries that keep changing. A MUD has very many small ones that never change once they are complete.

The layout code ran in txiki.js without changes to its source. Times in milliseconds there, for a mixture of short and wrapped entries, without painting to a terminal:

| | 1,000 entries | 10,000 | 50,000 |
| --- | --- | --- | --- |
| Add a line, Pi TUI's container, without `basis: 0` | 1.5 | 14 | 57 |
| Add a line, one array that only grows | 0.2 | 0.2 | 0.3 |
| Scroll, either | 0.2 to 0.3 | 0.2 to 0.3 | 0.2 to 0.3 |
| Change the width, either | 101 to 197 | 1,082 to 1,443 | 5,771 to 6,906 |

Both showed the same text. Wrapping took about 0.1 ms for each entry, so a screenful should take about 5 ms.

## Segmenter candidates

| Candidate | Graphemes | Words | Notes |
| --- | --- | --- | --- |
| `unicode-segmenter` 0.17.3 | Yes | No | MIT, TypeScript types, no dependencies, 138 KB unpacked with both module formats |
| `@formatjs/intl-segmenter` 12.3.7 | Yes | Yes, to be confirmed | MIT, 1.5 MB unpacked. May need more of `Intl` |
| Our own | Possible | Simple | Unicode properties work in txiki.js regular expressions |

Suggested: `unicode-segmenter` for graphemes, and a small word segmenter of our own that treats runs of letters, digits, marks and apostrophes as words. It would not divide Chinese, Japanese or Thai into words.

## Risks to look for

- **Long sessions.** See above. Typing probably costs as much as adding a line, because any change to the content seems to cause the same work. To be confirmed.
- **A virtual list may not fit `ScrollView`.** It takes the height from the number of finished lines, and a virtual list has not wrapped them all. Scrolling by ourselves could mean building mouse scrolling, selection and search again.
- **Pi TUI's `Text` is made for prose.** It drops blank lines and turns tabs into three spaces. Game output probably needs a small component of our own.
- **Leaving the program** prints the whole document to the normal screen.
- **Keys.** Pi TUI expects whole key sequences. Its own splitter uses Node's `events`, so it needs a stand-in or a replacement.
- **Updates.** The package changes often, and replacing files while bundling depends on their names. Pin the exact version.

## Stages

Each stage stops for review, and any of them can end the spike.

### 1. Load it

- Give the spike its own `package.json`, with exact versions of `@earendil-works/pi-tui` and `unicode-segmenter`. Keep the root packages unchanged.
- Bundle with `tjs bundle`, replacing only the Node modules, and set up `Intl.Segmenter`, `process` and `Buffer` first.
- Draw one frame with a `ScrollView` and an `Editor` to a pretend terminal that records what is written.

**Exit**: the same frame comes out in txiki.js and in Node. Record every replacement needed, and the size of the compiled program. Stop if Pi TUI's source must be changed.

### 2. Judge the segmenter

- Compare graphemes with Node's `Intl.Segmenter` over the official Unicode test file and a set of MUD-like lines: accents, box drawing, wide characters, emoji with joiners, flags, and damaged text.
- Compare words on ordinary commands, such as `get sword from corpse`, `don't`, `north-east` and `say "hi"`.
- Measure both on long lines.

**Exit**: graphemes agree except for listed differences in Unicode versions. Every difference in words is listed and judged.

### 3. Find the right list

Compare three lists:

| | List |
| --- | --- |
| A | Pi TUI's own container, with `basis: 0` |
| B | One array that only grows, with a limit on entries |
| C | A virtual list. It keeps every entry unwrapped, caches the wrapped lines of the newest few thousand for the current width, and wraps others when they are needed |

Start with C's main question: whether it can work inside `ScrollView`, with an array of estimated heights that is filled in as needed, or has to scroll by itself.

**Agreed behavior**

- All entries stay in memory, unwrapped, for this spike. Identify them by event number, so that older ones could later be loaded from Skeria's history. That is a larger task for another time.
- An entry can take no lines, one or several. Many events, such as GMCP, show nothing.
- When the size changes, wrap the visible entries at once. Wait until the size is stable for a moment before wrapping the rest of the cache, in small batches that do not delay typing. A further change cancels what is left.
- If the view was at the bottom, it stays at the bottom. If the user has scrolled back, the top visible entry stays where it is.
- Search should cover every entry and not only the wrapped ones. Pi TUI searches finished lines, so C would need its own search over the original text. Note what that takes, but do not build it.

**Measurements**

- 1,000, 5,000, 10,000, 50,000 and 100,000 entries, in mixtures of none, one and several lines, with some very long entries.
- Adding one line, a burst of 500, a key press, scrolling, jumping to the top, and a resize by dragging with many sizes in quick succession.
- The time for each, the longest pause, the time until everything is wrapped, and memory.
- Check that all three show the same screen, including after resizing, and that the pinned entry does not move.

**Exit**: a choice between the three, with the numbers. B is much simpler, so C must be clearly better to be worth it.

### 4. Use it by hand

- Write the txiki.js terminal, and run it with the chosen list and made-up output that keeps arriving while the user types, scrolls back, pastes and resizes.
- Measure the time from key to screen, processor use and memory, with the drawing included.
- Check that the terminal is restored after leaving, an error and a signal. Try it in the user's terminal and in Rex.

**Exit**: typing is never disturbed, and a key appears within 16 ms at the 99th percentile with 10,000 entries.

### 5. Try a real session

- Connect to a running `ske` session through its client protocol, with the practice game. Show the unfinished line, colors, hidden input, and losing and taking control.
- Use only the [documented protocol](../../../docs/client-protocol.md), and share no code with `src/`.
- Review the [faults noticed by hand](stage-4-by-hand.md#tried-by-hand) in stage 4, and decide which to look into.

**Exit**: a short report that recommends using Pi TUI, copying parts of it, or writing our own, with the reasons.

## Limits

- `ske`, `src/` and the root packages do not change. The only change outside this directory is to keep the root lint from checking it, because it has its own settings.
- No live games.
- Loading older history from Skeria while scrolling back is left out, and so is building a search.
- Images, Markdown, autocompletion and the clipboard are left out, unless they get in the way.
