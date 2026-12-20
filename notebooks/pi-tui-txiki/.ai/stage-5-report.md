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

Researched 2026-12-19. The changes for the first two are in `src/screen.ts`, and `drive-try-it.py use` tests them. The user tried both by hand.

1. **Selection color on the divider: fixed.** Pi TUI keeps a selection outside of the scroll area as rows of the screen, and it lasts until the next click. So when the composer changed height, such as after sending or deleting a line, the divider moved into the old highlight. Pi's issue [#10592](https://github.com/earendil-works/pi/issues/10592), open since October, asks to end a selection on typing. We call the public `tui.resetTextSelection()` when the text in the composer changes, and when the composer is replaced. The text is copied on release, so nothing is lost. A drag that ends on the divider still highlights it until then.
2. **The scrollbar in Terminal.app: not fixed, a limitation of that terminal.** In rows with Japanese text and emoji, it is shifted to the left, and more so the longer the text is. It is right in Ghostty, Rex and Tecolot. Sending it to a fixed column made no difference. A likely reason, not verified: Terminal.app counts some emoji as wider than it draws them, so all that follows in the row is drawn further to the left, whatever its column. The fixed columns of the scrollbar and the "newest below" label stay, because they help where a terminal only moves the cursor differently, as in Pi's issue [#11384](https://github.com/earendil-works/pi/issues/11384), which was closed as not planned.
3. **Terminal.app is choppier: left as it is.** See below.

### Terminal.app

The user measured four terminals with a small script:

| Terminal | Width of emoji | Shows an update at once |
| --- | --- | --- |
| Ghostty, Rex, Tecolot | 2, as Pi TUI expects | Yes |
| Terminal.app | Some are wider | No |

[Published measurements](https://ucs-detect.readthedocs.io/sw_results/apple_terminal.html) of Terminal.app 488.9 also find both faults.

- **Updates**: one step of the wheel redraws nearly every row, about 6 KB on a screen of 120 by 40. Pi TUI asks the terminal to show that as one update (mode 2026). Terminal.app cannot, so it may show a screen that is half drawn. That is likely the main cause of the choppiness.
- **Emoji**: whatever follows them in a row, including the scrollbar, is displaced. We know of no easy way to avoid it.
- **Copying**: it does not support OSC 52. See [stage 4](stage-4-by-hand.md).

It is usable, but not a terminal to design for. Nothing more is planned for it.

## Gaps in the client protocol's documentation

The protocol was enough for everything. But these had to be found by trying. They have since been added to the documentation:

1. The fields of `status` are not listed. Among them is `serverEchoes`, the only way to know on joining that input is hidden.
2. How to follow that afterwards: an `option` event with `side` `remote` and `option` 1.
3. A `tail` has `spans` and `controls`, like a line.
4. A finished `line` ends the `tail`, without an empty one.
5. With `XDG_RUNTIME_DIR`, the sockets are in its folder `skeria`, not `skeria/run`.

## If this continues

A new workplan would decide on the name of the program, where it lives and how it is installed, then on searching entries, loading older history, reconnecting, telling the game the size of the window, and suspending with ctrl+z. `play-it` has none of these.
