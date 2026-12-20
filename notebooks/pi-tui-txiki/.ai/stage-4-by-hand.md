# Stage 4: use it by hand

Done 2026-12-19, tested automatically and by hand. [Workplan](workplan.md)

`try-it` shows made-up output in the virtual list, with Pi TUI's composer below. Nothing is sent anywhere. Type `/help` in it.

**The goal is met.** With 10,000 entries and up to 1,000 new lines a second, 99% of keys appear within 12 ms, and typing is not disturbed.

## Speed

From writing a key to reading it back from a pretend terminal of 100 by 30, drawing in txiki.js included. The time that a real terminal needs to show it is not.

| Entries | New lines a second | Middle | 99% within | Processor |
| --- | --- | --- | --- | --- |
| 1,000 | 5 | 4.6 ms | 5.1 ms | 1% |
| 10,000 | 5 | 2.4 ms | 5.2 ms | 1% |
| 10,000 | 100 | 4.1–4.3 ms | 6.9–9.4 ms | 4–5% |
| 10,000 | 1,000 | 4.4 ms | 11 ms | 15% |
| 50,000 | 100 | 2.6–4.4 ms | 7.9–9.0 ms | 4–5% |

One run with 50,000 entries had 1% of its keys above 50 ms, and three later ones did not. The cause is not known.

Memory is 11 MB with 10,000 entries and 23 MB with 50,000.

## Checked automatically

- Typing while 200 lines a second arrive, with accents and wide characters
- Scrolling back: the view stays while output arrives and while typing, and the same entry stays on the screen after resizing
- Pasting two lines, and 3,000 lines. Pasting never sends anything.
- A key that arrives in two parts
- Selecting with the mouse and copying
- Leaving by `/quit`, ctrl+c, SIGTERM, SIGINT, SIGHUP, and an error in a timer, a microtask, a promise or while handling a key. Each time, the terminal was as before and the exit status right.

## What was learned

- **An uncaught error in a timer or a microtask ends txiki.js at once, without any event.** The terminal would stay unusable. So `setup.ts` runs every timer and microtask inside of a guard. `ske` needs the same for any interface that takes over the terminal.
- The terminal took about 200 lines, with Pi TUI's own code to divide keys. That needs an `EventEmitter`, which is replaced.
- On leaving, Pi TUI prints its whole document to the normal screen unless told `preserveScreen`.
- Copying uses OSC 52, which some terminals ignore or ask about. Terminal.app does not support it.
- The scrollbar covers the last column for a second after scrolling.
- Not done: suspending with ctrl+z, and slowing down for a terminal that reads slower than we write.

## Tried by hand

By the user, in Ghostty, in Rex (locally, and remotely from an iPhone) and in macOS's Terminal.app. It is fast and looks very good in Ghostty and Rex. Leaving by `/quit` and by `/fail timer` both work. The second prints a stack trace after leaving, as intended.

These were noticed. The [report](stage-5-report.md#faults-noticed-by-hand) has what is known about their causes. The first is fixed, and the others are limitations of Terminal.app:

1. **Selection color left behind.** After selecting and copying text of several lines in the composer, part of the divider line just above it occasionally keeps the selection's background color.
2. **Terminal.app: the scrollbar is misplaced.** While scrolling, it is occasionally shown a few cells too far to the left, only in rows with Japanese text and emoji. Low priority.
3. **Terminal.app: slightly choppier** than the others, but still quite fast. Low priority.
