# Working note: what one long session of real play shows

Draft, 2026-12-21. Nothing here is agreed · [Handoff](handoff.md) · [Architecture](architecture.md) · [Decisions](decisions.md)

**Since then:** `ske inspect` has been [built](archive/session-inspect/workplan.md), and the user has set the choice of GMCP packages aside for now.

## The session

One live session, still running when read: 25.7 hours, 13,717 events, 9.5 MB of history, one connection to the game and no gaps. It was read with `ske replay --json`, which reads the saved files and never touches the kernel. Analysis scripts live outside the repository, and nothing the game sent is quoted here: only counts and shapes.

**The kernel is older than the current code.** It was started on 2026-12-20 at 06:00, before client attribution and `window` events. So the history has no client origins, no `client` events and no `window` events. Their absence says nothing about the current code.

## What it shows

### Robustness

- **No diagnostics, no gaps, no skipped numbers** in 25.7 hours. Nothing the game sent was dropped or misunderstood.
- **No invalid UTF-8.** 1,252 lines had non-ASCII text, almost all box-drawing characters (U+2500 to U+2524), with no U+FFFD. CHARSET was never agreed, so the game simply sent UTF-8.
- **Escape sequences are plain SGR.** Of 70,938 controls, 70,937 were styles and one was a carriage return at the edge of a line. None was `unknown` or `broken`. Styles used 16-colour foregrounds and bold, with 83 RGB colours. No background colours, cursor movement, OSC or private modes.
- **Hidden input worked:** ECHO turned on once, for a password, and the two commands sent while it was on were recorded without their text.

### Telnet options

| Option | Outcome |
| --- | --- |
| NAWS | On. The game wraps some text at the size it was told (see below) |
| GMCP | The game agreed, and Skeria sent `Core.Hello` and `Core.Supports.Set` with `Char 1` and `Room 1`. **The game sent no GMCP message in 25.7 hours** |
| TTYPE | On |
| ECHO | On and off once, for the password |
| EOR | Never agreed |
| CHARSET | Never agreed |

### Prompts

- **No prompt was ever marked.** All 13,238 lines end in `newline`: no GA, no EOR, nothing committed.
- **The game has an unmarked status prompt,** a bracketed line that ends in a space. It sat as the tail for a median of 1.2 seconds, and up to 15, until a command was sent. The game then finished it with a newline. So in 389 of 470 commands, the history numbers the prompt line after the `input` event that answered it, and dates it before. That is the documented behaviour of an unmarked prompt (decision 12), and it now has a real example.
- **No client committed a tail,** although the client protocol allows it. A client that recognised this prompt could commit it, and the history would then put the prompt before the command.

### Lines and wrapping

- **Half of all lines are short or empty.** 5,259 lines (40%) are empty, and every one stands alone. Tables come through with no blank lines between rows, so these are the game's paragraph breaks, not a fault in Skeria's handling of line endings.
- **The game wraps some text and not other text.** Lengths peak at 99, 91 and 79 characters, so some text is wrapped to the 100 columns it was told, or to narrower fixed layouts. But 3,878 lines are longer than 100, and 3,806 of them start with a paragraph indent: prose is sent unwrapped, for the client to wrap. 93 lines are longer than 1,000 characters, up to 7,030.
- **Long lines are repeated.** 57 distinct lines over 200 characters appeared more than once, one of them 12 times.

### Storage

**A line's history costs about 6 times its own bytes.** Line events take 9.41 MB. Their text is 1.07 MB and the escape sequences as sent are 0.41 MB. The rest is the JSON for spans (2.33 MB) and for controls (about 6 MB), which repeats every style twice: once as a span and once as a `style` control with its position and meaning. The longest lines take 36 to 56 KB each. So:

- the 4 MiB of history in memory holds about 6,000 lines of this game, not the tens of thousands it might, and catching up reads from disk sooner;
- removing the repetition, or compressing finished files (see the [draft design](history-compression.md)), would each save most of it.

### Volume and timing

- **Output is light.** At its busiest, 270 lines in one second and 21.7 KB in another. Over 3,948 seconds with output, 3.4 lines a second. The measured cost of a coloured line, about 116 µs, is not a concern at this volume.
- **Commands are spread out:** 470 in 25.7 hours, with a median of 8 lines of output between them, a tenth over 26, and one of 2,513.
- **The game sends something about once a minute when idle,** a single empty line. The longest silence was 62 seconds.
- **One client played the whole session,** with no takeover.

## What this suggests

Candidates, not decisions.

1. **GMCP packages need to be chosen for each game.** Skeria asked for `Char 1` and `Room 1` and received nothing. Either the game offers other packages, or it wants something else first. This belongs to [the wider configuration](handoff.md#possible-next-steps), and needs a short live check of what the game offers, with the user's approval.
2. **Prompt recognition belongs to clients, and it matters.** With no GA or EOR, every prompt here is unmarked. A client that recognises a prompt can show it as one and commit it. The recognising pattern is specific to the game, so it would come from the user's configuration, never from Skeria's code. The TUI and the bridge could both use one.
3. **The history format repeats itself.** Storing style controls once, or compressing finished files, would make the history several times smaller and let memory hold more. A design question, worth its own workplan.
4. **Wrapping is the client's job for prose.** The TUI already wraps. The bridge passes long lines on for the MUD client to wrap. A view without wrapping, from the handoff, would help with the tables rather than the prose.
5. **Performance is not the first concern for this game.** Its output is light. The profiling item stays, for games with heavier output.

## Tooling

### In `ske`, for any game

- **`ske inspect SESSION`** (or `ske stats`): the summary behind this note, for any saved or running session. Integrity, events by kind and size, the timeline of options, line endings, an inventory of escape sequences and styles, GMCP packages with counts and sizes, and the busiest moments. It reads the files, as `replay` does, and prints text or JSON. Useful on first contact with any game, and as a first look when something goes wrong.
- **`ske export SESSION --as text|ansi|html`,** from the handoff. Plain text also makes `grep` useful on history.
- **Filters for `ske replay`:** `--kinds`, as `subscribe` has, and a range of times or sequence numbers, so that a slice of a long session can be read without a script.
- **A synthetic workload shaped like real play:** a generator in `test/` that produces output with the same proportions as a real session, made from counts like these and none of its text. It would drive the TUI, the bridge and the measurements with realistic line lengths, style density and bursts.

### Outside `ske`, for one game

These would live in `~/.claude/projects/-Users-jcheng-Developer-skeria/live-tests/`, or in a repository of the user's own, never here.

- **A prompt pattern for the game,** first as a script that checks it against saved history, then as configuration that a client reads.
- **A status observer** that reads the game's status prompt and keeps the numbers in it, for a status pane. It needs no GMCP.
- **A text-based room observer,** if the game turns out to offer no room information over GMCP.
- **The analysis scripts behind this note,** kept with the live-test scripts.
