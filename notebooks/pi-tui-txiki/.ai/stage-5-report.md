# Stage 5: a real session, and what to do next

2026-12-19. [Workplan](workplan.md)

## Recommendation

**Use Pi TUI, as a dependency with an exact version, in a separate program.** It runs well on txiki.js, and nothing in it had to be changed. Copy parts of it (its license is MIT) only if an upgrade breaks something that we rely on. Do not write our own: its composer, selection, key handling and drawing are about 10,900 lines that work.

- **A separate program**, because the kernel stays free of UI, and because a session goes on when its UI ends. `ske play` stays as the simple client.
- **An exact version**, because there were 71 versions between May and December 2026, and we import files that it does not offer as its public interface. The checks in this folder would show what an upgrade breaks.
- **Our own list**, not Pi TUI's. It relies on how `ScrollView` works inside. See [stage 3](stage-3-lists.md).

## What was tried

`play-it` shows a running `ske` session and controls it. It was written from the [client protocol](../../../docs/client-protocol.md) and shares no code with `src/`. `python3 scripts/drive-play-it.py` runs it on a real `ske` with a game of its own, and all of this works:

- Colors, and an unfinished line that is finished in place
- Commands, empty lines and several pasted ones
- A password: what is typed shows as dots, is never drawn or kept, and the draft from before returns. It also works when joining while input is hidden.
- Losing control to another client, keeping the draft, and taking and giving back control with ctrl+t
- The end of a session, and a `ske` that is killed
- 20,000 lines at once, in about 4 s, with no key slower than 11 ms
- The practice game, from its login to the end

The list got a last entry that can be replaced, for the unfinished line. The random check covers it. The test also found that the status line did not change on scrolling, because Pi TUI draws nothing again when only a scroll position changes. That is fixed.

## What we had to write

| Part | Lines |
| --- | --- |
| Virtual list | 360 |
| Terminal for txiki.js | 180 |
| Opening and leaving the screen | 140 |
| Protocol client | 130 |
| Stand-ins for Node and `Intl`, with the segmenter | 160 |
| Styles | 70 |
| Hidden input | 70 |

`play-it` itself has 280 more. The compiled program is 6.7 MB, and txiki.js alone is 6.4 MB.

## What to know about Pi TUI

- The composer removes spaces from both ends of what is sent.
- A `\` just before enter starts a new line instead of sending.
- It has no hidden input.
- Its own search is slow on a long list. See [stage 3](stage-3-lists.md).

## Faults noticed by hand

1. **Selection color on the divider: probably explained.** Pi TUI selects whole rows of the screen and does not stop at the edges of the composer. If the mouse ends one row too high, part of the divider is selected, and all of it stays highlighted until the next click. 400 random selections left no color behind after they ended. It would have to be changed in Pi TUI, or by replacing how the mouse is handled.
2. **The label in Terminal.app: a likely cause, not confirmed there.** Pi TUI writes the label after the text of the row. If the terminal draws an emoji in that row narrower than Pi TUI expects, the label moves to the left. Drawing it at a fixed column would avoid that.
3. **Terminal.app is slightly choppier**: not looked into.

## Gaps in the client protocol's documentation

The protocol was enough for everything. But these had to be found by trying, and belong in `docs/client-protocol.md`:

1. The fields of `status` are not listed. Among them is `serverEchoes`, the only way to know on joining that input is hidden.
2. How to follow that afterwards: an `option` event with `side` `remote` and `option` 1.
3. A `tail` has `spans` and `controls`, like a line.
4. A finished `line` ends the `tail`, without an empty one.
5. With `XDG_RUNTIME_DIR`, the sockets are in its folder `skeria`, not `skeria/run`. This one belongs in `docs/usage.md`.

## If this continues

A new workplan would decide on the name of the program, where it lives and how it is installed, then on searching entries, loading older history, reconnecting, telling the game the size of the window, and suspending with ctrl+z. `play-it` has none of these.
