# Stage 3: find the right list

Done 2026-12-19. [Workplan](workplan.md)

**Use the virtual list (C).** It works inside Pi TUI's own `ScrollView`, with no change to Pi TUI. Every frame is short at every size, including the first one after a resize. The other two stop everything for a second at 10,000 entries and for more than four at 50,000.

`sh scripts/lists.sh check` compares the lists with a simple layout, and `sh scripts/lists.sh speed` times them.

## The three lists

- **A, container**: Pi TUI's `Container` with a component for each entry
- **B, growing**: one array of wrapped rows that grows at the end, with a limit
- **C, virtual**: entries in memory, and wrapped rows only for what is visible and the last 3,000 used

## Speed

Milliseconds in txiki.js, at 100 by 40. About a quarter of the entries have no text, most take one row, some take several, and one in 2,000 has 10,000 characters.

| | A 1,000 | A 10,000 | A 50,000 | B 1,000 | B 10,000 | B 50,000 | C 1,000 | C 10,000 | C 50,000 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Frame after one new entry | 2.4 | 11 | 37 | 1.6 | 1.5 | 1.1 | 1.7 | 1.3 | 1.4 |
| Frame after scrolling | 2.1 | 7.2 | 21 | 1.6 | 1.6 | 1.2 | 1.7 | 1.3 | 1.3 |
| First frame after a resize | 112 | 1,300 | 4,449 | 129 | 1,011 | 4,145 | 7.5 | 16 | 32 |

After the width has been the same for 150 ms, C wraps its newest 3,000 entries again in batches of about 4 ms. That is done 235 ms after the resize, the wait included. The longest pause in it was 16 ms, because a very long line cannot be divided.

Adding an entry to C costs 0.02 ms, to measure its width. That is 1 s for 50,000 at once, so a long history should be added in parts.

## How the virtual list works

- `ScrollView` asks for the length of the array of rows, and then reads only the visible rows. So C returns a `Proxy` that calculates both. **This relies on how Pi TUI works inside**, so look at it again with each new version.
- An entry that fits in the width takes exactly one row, so only longer ones need an estimate. They get their right height when they come within two screens of the view.
- The view is held by the entry at its top and the row in that entry, not by a row number. Other heights can change without moving anything.
- On a resize, a view at the end stays at the end. Otherwise the same entry stays at the top.
- Pi TUI asks for the length before it tells `ScrollView` a new height. A list that uses the old height there moves the view. Both B and C had this fault at first.

## Checks

Random use, with the screen compared after every step: new entries, scrolling by up to two screens, jumps to both ends, resizing, and waiting. 36,000 steps of C were right in Node and 1,600 in txiki.js. A and B were right, too.

Seven faults were planted in C while it was being written. Five were caught, some in only one run of a few hundred. Two were not: not measuring ahead below the view, and using only the old height of the view to decide how many rows to measure. Both remain as precautions that no run has shown to be needed.

## What is not exact

- After a jump of more than four screens into entries that have not been seen, the view can be a few rows from where the same number would be in A or B. Only dragging a scrollbar does that.
- The number of rows, and so the size of a scrollbar, is partly an estimate.
- **Pi TUI's own search reads every row**: 0.85 s at 10,000 entries and 4.4 s at 50,000. Searching the text of the entries instead would avoid wrapping. That belongs to a later plan.
- C has no limit on its entries. They stay in memory, as agreed.
