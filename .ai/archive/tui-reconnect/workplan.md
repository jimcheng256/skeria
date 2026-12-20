# Workplan: reconnect and rejoin from the TUI

Complete and archived · [Handoff](../../handoff.md) · [Decisions](../../decisions.md) · [Architecture](../../architecture.md) · [Usage](../../../docs/usage.md#when-the-session-ends)

## Commits

| Increment | Commit |
| --- | --- |
| 0. Workplan | `2eb3602`, `9237db7` |
| 1. The divider and sections | `ed00e0b` |
| 2. Reconnect | `7ef7010` |
| 3. Rejoin | `649166c` |
| 4. Making room in earlier sessions | `f1cd15e` (a fix to 2), `de9dda8` |
| 5. Documentation | `f6eae3c` |

## Goal

When a session ends, the player can connect to the same game again without leaving the screen. In `ske play`, a key reconnects: it starts a new session with the same name, host and port, and moves the screen to it. The old output stays above, and a divider separates it from the new session. If only the TUI's socket was lost and the session is still running, the same key rejoins it instead. Whatever is in the composer is kept.

## Terms

This plan uses two words, and never one for the other:

- **Reconnect:** start a new session with the same name, host and port. That means a new kernel, a new connection to the game, a new session ID and a divider in the transcript. If another client has already reconnected, this TUI reconnects by moving to that new session instead of starting one.
- **Rejoin:** attach the TUI again to the same running session, whose connection to the game never ended. Only the TUI's socket to the kernel was lost. No kernel starts, the game sees nothing, and there is no divider.

The kernel never reconnects. It has one connection to the game for its whole life.

This does not reopen the old session. [Decision 27](../../decisions.md) stands: a session ends with its connection. Reconnecting starts a new kernel with a new session ID, and the old history stays saved and readable as before. The TUI only makes that step quick.

Telling the game the window size is a separate workplan.

## Where things stand

- On `bye`, `SessionScreen.#end` marks the screen ended. The status line says "ended, ctrl+c leaves", and Enter refuses to send.
- If the socket closes without `bye`, the screen ends with "the session stopped answering". The kernel may have been killed or crashed, or it may have dropped only this client and still be connected to the game. The TUI cannot tell which until it asks.
- The first `status` reply gives the name, `host` and `port`. This is all a new start needs. The TUI keeps only the name now.
- `home()` passes `startNewSession` and `connect` into the start screen. `ske play NAME` opens the session screen directly and has neither.
- `HistoryBackfill` is built with one session ID and cannot change it.
- The kernel sends `bye` before it releases its lock and exits (`src/kernel/serve.ts`). A start right after `bye` can therefore be refused with "already running".

## What the player sees

| State | Status line | Keys |
| --- | --- | --- |
| Ended, after `bye` | `NAME · session ended · REASON · ctrl+r connects again · ctrl+c leaves`, where the reason, such as "the session stopped answering", appears only when there is one | Ctrl-R reconnects. Ctrl-C and Ctrl-D leave as now |
| Lost, the socket closed without `bye`, and the automatic attempt to rejoin failed | `NAME · lost the session · ctrl+r tries to rejoin · ctrl+c leaves` | Ctrl-R rejoins if the session is still connected to the game, and otherwise reconnects |
| Reconnecting | `NAME · connecting to HOST:PORT · ctrl+c cancels` | Ctrl-C cancels and returns to Ended. Other keys edit the composer |
| Rejoining | `NAME · rejoining · ctrl+c cancels` | Ctrl-C cancels and returns to Lost |
| Failed | `NAME · no connection · ctrl+r tries again · ctrl+c leaves`. The reason goes into the transcript as a dim `-- REASON` notice, because it can be long enough to push the keys off the line | As in Ended |
| Playing | As for any running session | As now |

- Ctrl-R is unused in the TUI and in Pi TUI's editor. It acts at once, without asking first, because Ctrl-C cancels. If an attempt to rejoin finds the session gone, it reconnects instead, and the status line changes to say so.
- Ctrl-R is offered after any end, including one the player chose with `ske stop`, `disconnect` or `ske shutdown`. The TUI does not always know the reason.
- Enter while ended or lost keeps the draft and says `nothing was sent: ctrl+r connects again` or `nothing was sent: ctrl+r tries to rejoin`.
- After reconnecting, a full-width divider goes into the transcript. See [The divider](#the-divider). The new session's output follows it, starting with its own `-- connected to HOST:PORT` line.
- **When the socket closes without `bye`, the TUI tries once to rejoin, at once.** Rejoining opens no connection to the game, and a lost socket with a running session is a fault in Skeria, not the player's choice. The status line shows Rejoining. If the session is still connected, `-- rejoined` appears and play goes on. If not, the screen shows Lost and waits for Ctrl-R. The automatic attempt never reconnects.
- Nothing is sent by itself, and nothing reconnects by itself. The player logs in again by typing, as after `ske start`. Lines typed while ended stay in the composer and are not sent until the player presses Enter again.
- Search and scrolling cover both sessions' output, up to the 10,000-entry cap, which counts entries from both.
- The new session opens like any other: its last 1,000 events, or as many as `--last` said. Ctrl-Shift-O then loads older pages of the current session between the divider and its first line. It never loads more of an earlier session, whose older pages are available through `ske replay`.
- Each further reconnect adds another divider. Only the newest session can load older pages.
- **No output appears twice.** Each session has its own ID and its own events, numbered from 1, so the new session's last 1,000 events and its older pages hold none of the previous session's lines. The previous session's unfinished line became a line of that session when its connection closed. Rejoining shows the same session again, and is covered in [Rejoining](#rejoining).

## Design

### Starting the new session

- Keep the `host` and `port` from the first `status` reply in the session screen.
- Give `SessionScreenOptions` two functions, both supplied by `src/cli/commands.ts` for `home()` and `play()`:
  - `start(signal)`: run `ske start NAME HOST PORT --detached` through `launch()`, as `startNewSession` does. The TUI does not import `src/runtime/launch.ts`.
  - `connect()`: open a `KernelClient` to the name, as now.
- `ske play NAME` gets the same ability, because it uses the same screen.

### Reconnect or rejoin

This decides between reconnecting and rejoining. The automatic attempt after a lost socket runs steps 1 and 3 only, and goes to Lost if they do not lead to rejoining. From Lost, the TUI first tries to connect to the socket and goes to step 1 without running `start`. From Ended, it looks at the socket before each `start`, and again after a `start` that fails, because the old kernel may still hold the lock for a moment after `bye`. That needs no matching of the error's text. The steps, in `reconnect()` in `src/tui/reconnect.ts`:

1. Connect to the socket and read `hello`. A kernel that turns the client away counts as one that is ending. If there is no socket, run `start`. If it fails and there is still no socket, fail with its message.
2. If its session ID differs from the one the screen was showing, another client has already reconnected. Reconnect by moving to that session instead of starting one, with a divider as usual.
3. If it is the session that the screen was showing, ask for its `status`. If it is still connected to the game, the session never ended: only the TUI's socket closed, as when the kernel drops a client after an internal error. Rejoin it (below).
4. Otherwise it is ending. Wait 100 ms and look again, for up to 3 seconds in all.
5. After that, fail: "the session that ended still has the name".

### Rejoining

**Missed output.** The screen keeps the highest sequence number that it has shown, from live events and gaps. It subscribes with `after` set to that number, so the kernel sends what was missed through the usual catch-up, from memory or disk, marked as replayed. Then live output goes on. Nothing appears twice and nothing is skipped. A range that could not be saved arrives as a gap notice, as it does anywhere else. A dim `-- rejoined` notice goes before the missed output. There is no divider, and the same `HistoryBackfill` carries on.

**A long absence.** If the TUI was lost for hours, there can be more missed events than the scrollback holds. They would evict everything shown before, and take seconds to draw. The TUI estimates the count from `latest` in the `hello` message, minus the last number shown. If that exceeds the cap less one, it subscribes with `last` set to the cap less one instead, so that the notice is the oldest entry kept and is not evicted at once, and the notice says how many were left out: `-- rejoined; 40,213 earlier events not shown, ske replay has them`. The estimate counts every kind, so it can be high. It decides only which request to send. The TUI does not fill the hole later. Ctrl-Shift-O still loads only above the section's first line, so the hole stays a hole.

**Commands in flight.** Today, losing the socket clears the commands that were on their way (`CommandQueue.ended()`), so they may or may not have been sent. While Lost, the queue keeps them instead. On rejoin, the missed events settle each one by its request ID:

- An `input` event with its request ID means that the kernel accepted it. A later `input-failed` for that `seq` gives `discarded` or `uncertain`. Otherwise it was written, because leaving control does not discard what was queued (decision 25).
- If no `input` event has its ID by the time catch-up ends at `live`, the kernel never accepted it. It goes back into the composer, as refused commands do now. Hidden commands are dropped as now, never shown.
- Commands still waiting in the TUI were never sent, and go back into the composer the same way.
- A notice says what happened, for example `-- commands while the session was lost: 2 sent, 1 not sent`. It says "may have been sent" for the uncertain ones. It does not say that the unsent ones are back in the composer, because hidden ones are not.
- If the catch-up skipped events because of a long absence, commands whose events fall in the skipped range cannot be settled this way. They are reported as possibly sent, as today.
- If the TUI reconnects instead, every command in flight is treated as today: the old session is over.

**Other state.** The kernel released control when the socket closed, so the TUI asks for it again without takeover. If another client has taken it meanwhile, the TUI watches and says so, as on first opening. Hidden input comes from the new `status`, and the unfinished line from the kernel's current tail. The TUI's own copy of the tail is dropped.

This needs no new protocol. An alternative is to wait until the old kernel's `pid` from `status` is gone, but the TUI has no runtime call for that, and the `hello` check also covers a second client that reconnected first.

### Swapping the client in place

- Close the old `KernelClient`. Replace it in `CommandQueue`, `HistoryBackfill` and the receive loop. The simplest way may be to give the screen a small holder for the current client and session ID that each part reads from, rather than recreating `SessionScreen`.
- Start a new `HistoryBackfill` for the new session ID. Its cursor starts from the new subscription, exactly as on first opening.
- Subscribe with `last` and `readableKinds`, as on first opening. `after: 0` would avoid backfill, but it could load a long session in full if another client started it first, and evict all of the previous output.
- Reset the tail, the hidden-input state from the new `status`, the notice and `#hasEnded`. Keep the transcript, the composer, its history and the scroll position. If the player is following the end, keep following.
- Acquire control without takeover, as on a `connection` `open` event now. In a new session nobody else has it, unless another client reconnected first.
- `CommandQueue` already discards commands at the end. Check that nothing queued against the old client can reach the new one.

### The divider

- **It is drawn by the TUI, not taken from an event.** It belongs to neither session. The new session's first event already renders as `-- connected to HOST:PORT` (`describe()` in `src/cli/render.ts`). Marking that event as a banner would mark it on first opening and in `ske replay`, too.
- **It is an ordinary entry, with one flag.** Add `banner?: "shade" | "rule"` to `Entry` in `src/tui/virtual-list.ts`. It names the style, because `wrapEntry` does not know whether color is on. The entry has no `through`, so eviction and the backfill cursor pass over it, as `#show` already allows. It goes into the list just before the new subscription's events, and the section boundary follows it. See [Older history after a reconnect](#older-history-after-a-reconnect).
- **Resizing needs nothing extra.** `wrapEntry()` wraps each entry for the width that it is given, and `#changeWidth` clears the row cache on every change. For a banner, `wrapEntry` wraps as now, then pads each row with spaces to the width and puts it on a background color, `\e[48;5;236m … \e[49m`. A row of exactly the width is still one row, so the height estimate stays right. Search, scrolling and the cap treat it like any other entry. Nothing else in the drawing code changes.
- **Text:** ` new session · HH:MM `, in the default foreground. The connected line below it names the place.
- **Without color,** as with `NO_COLOR`, it is a dim rule of the same width: `── new session · HH:MM ──────`, padded with `─` in `wrapEntry`.
- **Color 236 is a dark gray.** It is subtle on a dark theme, but a dark band on a light one. The TUI cannot learn the background color without asking the terminal, so this is accepted for now and can be revisited with a configuration file.

### Older history after a reconnect

Today `HistoryBackfill` calls `list.prepend()`, and `VirtualList.prepend` inserts at the head of the list (`#reindex` unshifts). After a reconnect that is above the previous session's output, which is the wrong place. The change stays inside `VirtualList`:

- **A boundary in the list.** `VirtualList` keeps the index where the current session's entries begin, and `prepend` inserts there instead of at the head. It starts at the head, so nothing changes until the first reconnect. A new method, say `startSection()`, moves it to the current end, just after the divider, before the unfinished line.
- **Keeping it right.** `#reindex` already shifts every index when it compacts evicted entries or inserts a page. It takes an insertion index as well, splices there instead of unshifting, shifts cached rows only at or after it, and moves the boundary with them. `removeOldest` moves it down if the evicted entry was before it. Once the old output and the divider are all evicted, the boundary is at the head again, and eviction goes on into the current session as it does now, advancing the backfill cursor.
- **Only the current section moves the cursor.** Today `#show` passes the `through` of every evicted entry to `HistoryBackfill.evicted()`. After a reconnect, an evicted line of an earlier session carries that session's sequence number, which would move the new session's cursor. `removeOldest` reports whether the entry was before the boundary, and only entries of the current section reach `evicted()`.
- **Keeping the view still.** `prepend` restores the top entry today by shifting it by the number inserted. It shifts it only when the top entry is at or after the boundary. If the player is reading the old session above the boundary, the rows below grow and the view does not move. If they are following the end, it keeps following.
- **The cap.** It counts entries from every session. Until Increment 4, earlier sessions' entries are not evicted to make room for a page, and if they fill the cap, Ctrl-Shift-O says "scrollback is full". Increment 4 changes that. See [Making room in earlier sessions](#making-room-in-earlier-sessions).
- **The automatic modes.** `backfill-at-top` now means the viewport's top is at or above the boundary, not at row 0 (`VirtualList.isAtOrAboveSection`). It compares the row of the view's top with the row of the section's start, both from the same heights, so it holds where heights are still estimates. An exact row number for the section would need every entry above it wrapped, so scrolling to the top of an earlier session does not fetch pages for it. `backfill-all` is unchanged.
- **A new `HistoryBackfill` on each reconnect.** The old one is closed. A page reply for the old session that arrives late is ignored, because its ID and session no longer match.

### Making room in earlier sessions

Live output already evicts the oldest entries first, so earlier sessions go before the current one. Loading older pages does not evict at all. After a few reconnects, earlier sessions can fill the 10,000-entry cap and stop Ctrl-Shift-O, although the current session matters more. Increment 4 lets a page take their place.

- **The current session comes first.** Entries before the boundary, earlier sessions and their dividers, can be evicted to make room for a page of the current session. Entries of the current session are never evicted for a page, as now.
- **Space for a page** is the free space under the cap plus the entries before the boundary. `HistoryBackfill` gets both from the list, instead of `count` alone.
- **Oldest first.** Before inserting a page, evict from the head as many as the page needs beyond the free space, and no more. An earlier session is trimmed from its top, then its divider, then the next session. A divider whose session above it is gone stays until its turn, and still marks where a session began.
- **The cursor does not move.** These evictions are all before the boundary, so they never reach `evicted()`.
- **The view.** If the top entry survives, it stays on the same wrapped row. If it is evicted, the view moves to the oldest retained entry, as live eviction does now. Following the end keeps following.
- **The status line** says `earlier sessions trimmed` for the page that first evicts something before the boundary, so the player knows why the top changed. "Scrollback is full" now means the current session alone fills the cap.
- **Manual and automatic loading alike.** Ctrl-Shift-O and both automatic modes use the same space and evict earlier sessions as needed. Each stops where it stops now: at the start of the current session's history, or when the current session alone fills the cap. In `backfill-all`, an idle session therefore trims earlier sessions until the current one fills the cap or reaches its start.
- **Rejoining** is unchanged. Its catch-up is live output, which already evicts the oldest first.

### Cancelling and failure

- Ctrl-C while reconnecting aborts the signal. `launch()` then sends SIGTERM to `ske start`, which stops the kernel that it is launching, as on the start screen.
- If the connection fails, the screen stays ended and shows why. Ctrl-R tries again. There is no automatic retry.
- If the TUI is closed while reconnecting, the same signal is aborted. No kernel is left behind.

### `ske play --plain`

Out of scope. It still exits when the session ends.

## Increments

0. **Workplan.** Agree on this plan and record its [decisions](#decisions-in-this-plan) in `decisions.md`. Link it from the handoff.
1. **The divider and sections.** Add `banner` to `Entry` and its padding in `wrapEntry`. Add the section boundary to `VirtualList`, and point the at-top check at it. Pass only the current section's evictions to `HistoryBackfill.evicted()`, using `VirtualList.earlierCount`. These need no kernel, so the review is the unit tests. Nothing calls `startSection()` yet, so the TUI behaves as before. The divider is first seen in the packaged TUI in Increment 2, rather than behind a trigger that exists only for testing.
2. **Reconnect.** Pass `start` and `connect` to the session screen. Add Ctrl-R, the Ended, Reconnecting and Failed states, the wait for the old kernel, moving to a session that another client started, and the client swap. Test that only the current section's evictions reach `HistoryBackfill.evicted()`. Move the eviction loop into `trimScrollback()` in `src/tui/history-backfill.ts`, so that it can be tested without a screen. Until Increment 3, a socket that closes without `bye` shows Ended with "the session stopped answering", and Ctrl-R reconnects. Review in the packaged TUI with the practice game, which can be stopped and started again. The packaged tests are in `test/tui-reconnect.test.ts`.
3. **Rejoin.** Add the Lost and Rejoining states, the automatic attempt, missed output, the limit for a long absence, settling commands in flight, and the state restored after rejoining. Add the relay for the tests. Review in the packaged TUI. `findRunning()` in `src/tui/reconnect.ts` decides whether to rejoin: the same session ID, still connected to the game. The automatic attempt goes back to Lost whatever happens, and never shows Failed.
4. **Making room in earlier sessions.** Let a page, manual or automatic, evict entries before the boundary, oldest first, as [described above](#making-room-in-earlier-sessions). Review in the packaged TUI after several reconnects that fill the cap. The unit tests are in `test/txiki/test-history-sessions.ts`, and the packaged ones in `test/tui-sessions.test.ts`, which builds its own `backfill-all` binary in a temporary folder. The first page reports `earlier sessions trimmed`, and so does each later page that trims; `start of history` and `scrollback is full` take precedence. This increment also fixes a race from Increment 2: when two screens reconnect at once, the one whose start fails can look before the other's new kernel listens, and used to fail with "already running". The kernel's startup report now carries `code: "name-held"` (`StartFailed` in `src/runtime/launch.ts`), and `reconnect()` keeps looking, within the same 3-second limit, only for that code.
5. **Documentation.** Update `docs/usage.md` (the keys, "The game disconnects", and troubleshooting), `architecture.md` (known limits) and the handoff.

Each of 1 to 4 is reviewed in the packaged TUI before the next begins. Its tests come from the matching part of the Verification section. Confirm each increment and its review boundary before implementation. Leave each uncommitted for review unless directed otherwise.

## Verification

- **Unit tests** in `test/txiki/` for choosing between reconnecting and rejoining: the name becomes free on the second try, another session took the name, the same session is still connected and is rejoined with `after` set to the last number shown, the ended session is still there after 3 seconds, and cancelling while waiting. For rejoining: `last` is used when the estimate exceeds the cap and `after` at or below it, and the notice counts what was left out.
- **Unit tests** in `test/txiki/` for `CommandQueue` across a rejoin: commands kept while lost, settled by request ID from replayed `input` and `input-failed` events, returned when no `input` event matches by `live`, hidden ones dropped, ones in a skipped range reported as possibly sent, and `ended()` still clearing everything for a reconnect.
- **Unit tests** for the session screen's state changes: one automatic attempt to rejoin when the socket closes without `bye`, none after `bye`, and it never reconnects. Ctrl-R only when ended or lost, Ctrl-C while reconnecting or rejoining cancels without leaving, a failure keeps the screen ended with its reason, and a second Ctrl-R while reconnecting does nothing. The ended status line suggests connecting again and the lost one suggests rejoining, and Enter in either says so.
- **Unit tests** in `test/txiki/test-virtual-list-sections.ts`, for `wrapEntry` with a banner: every row is exactly the width, a narrow width wraps the text and pads each row, the rows follow a change of width, and the dim rule is used without color.
- **Unit tests** in `test/txiki/test-virtual-list-sections.ts` for the section boundary. The existing tests in `test/txiki/test-virtual-list.ts` cover a list without sections:
  - Before any reconnect, `prepend` behaves exactly as now. The existing tests pass unchanged.
  - After `startSection()`, a page lands between the divider and the first entry of the current section, in order, and nothing above the divider moves.
  - With the top entry above the boundary, the view stays on the same wrapped row after a page. With it below, it moves by the inserted rows as now. Following the end keeps following.
  - Eviction before the boundary moves it. Evicting the divider and everything above it puts the boundary at the head, and later pages still land there.
  - Compaction after many evictions keeps the boundary and the cached rows right. Check against a list rebuilt from scratch, as the random check does.
  - Three sections in a row: each `startSection()` moves the boundary, and pages go only into the newest section.
  - The unfinished line stays last across all of these.
- **Unit tests** in `test/txiki/test-history-backfill.ts`: a late reply for a closed backfill is ignored, and "scrollback is full" when earlier sessions fill the cap, until Increment 4. An evicted entry of an earlier session does not move the cursor, and one of the current section does.
- **Unit tests** for Increment 4, in `test/txiki/test-history-backfill.ts` and `test/txiki/test-virtual-list-sections.ts`:
  - Space for a page counts the entries before the boundary. A page larger than the free space evicts exactly what it needs from the head, and nothing at or after the boundary.
  - A page larger than the free space and everything before the boundary inserts its newest entries that fit and keeps the cursor right for the rest, as partial pages do now.
  - Eviction runs through an earlier session, its divider, then the next session, in order. The boundary ends at the head once nothing is left before it.
  - The cursor does not move for these evictions.
  - The view keeps its row when its top entry survives, and moves to the oldest retained entry when not. Following the end keeps following.
  - `earlier sessions trimmed` appears on the first page that evicts, and "scrollback is full" only when the current session fills the cap.
  - Both automatic modes evict before the boundary as manual loading does, and stop only at the start of history or when the current session alone fills the cap. Neither evicts at or after the boundary.
- **Unit tests with several earlier sessions,** for Increment 4 and for live eviction. Build a list of three earlier sessions and the current one, `S1 D2 S2 D3 S3 D4 S4`, where `D` is a divider. Give the sessions different sizes and distinctive text, and include an earlier session with only its connected line, so that two dividers are nearly adjacent. Then evict one page at a time until `S4` alone remains, and check after every page:
  - What remains before the boundary is a suffix of `S1 D2 S2 D3 S3 D4`, so no entry of a later session is gone while an earlier one remains. The pages of `S4` sit after `D4`, in order.
  - Each earlier session is trimmed from its top in turn: all of `S1`, then `D2`, then all of `S2`, then `D3`, then `S3`, then `D4`.
  - The boundary still points at the first entry of `S4`, and the retained count never exceeds the cap.
  - The cursor of the current session moves for none of these evictions.
  - The cached rows match a list rebuilt from the remaining entries.
  - One page that needs more than the rest of an earlier session evicts across the boundary between two earlier sessions, for example the end of `S1`, `D2` and the start of `S2`, in a single step.
  - The view: with its top entry in `S2`, evicting `S1` leaves it on the same row. Evicting that entry moves it to the oldest retained entry. Following the end keeps following throughout.
  - Live output that passes the cap evicts in the same order, and also moves only the current session's cursor.
- **Tests of the built program** in `test/tui.test.ts`, with the local fixture world and the pretend terminal:
  - The game closes the connection. Ctrl-R starts a new session, the divider fills its row, the new game's first line follows, and a typed command reaches the new connection. After a resize with `stty cols`, the divider still fills its row.
  - The draft in the composer survives reconnecting.
  - **More than one reconnect in the same TUI.** End and reconnect three times in a row without leaving. Each time there is one new divider, a new session ID in `ske list --all`, control is taken, and a command reaches the newest connection only. The transcript reads in order: first session, divider, second, divider, third, divider, fourth.
  - **Older history after reconnecting.** Give the new session more than `--last` events before this TUI moves to it, by letting another client reconnect first. Ctrl-Shift-O inserts its older pages below the newest divider and above its first loaded line, and reaches "start of history" without touching earlier output. Repeat after a second reconnect, and check that pages go below the newest divider only.
  - **No duplicates across a reconnect.** The previous session ends with more than 1,000 events and an unfinished line, and the new one sends a few lines. Each line appears once in the transcript, on its side of the divider, and none of the old session's text appears below it.
  - **Rejoining.** Put a relay between the TUI and the kernel's socket, like the one in `test/measure-tui-history.ts`, so that a test can drop only the TUI's connection while the game stays connected. Nothing in the kernel changes for this.
  - **The automatic attempt.** The relay drops the connection and accepts the next one. The TUI rejoins without a key, shows `-- rejoined`, and no lines are missing or repeated.
  - **Rejoining by hand.** The relay drops the connection and refuses the next, so the automatic attempt fails and the screen shows Lost. While it is away, the game sends more lines. Then the relay accepts again, and Ctrl-R rejoins the same session ID with no divider. The lines sent in between appear once, in order after the `-- rejoined` notice, and nothing shown before the drop appears again. No new kernel is started.
  - **Rejoining after a long absence.** More than 10,000 events arrive while the TUI is lost. Rejoining shows the newest 10,000 at most, with a notice giving the number left out. The scrollback stays at the cap.
  - **Commands across a rejoin.** Drop the socket with three commands in flight: one the kernel has accepted and written, one it has accepted but the game's connection holds back, and one it never received. After rejoining, the first is reported sent, the second follows its settled outcome, and the third returns to the composer before any draft. A hidden command that was never received is not shown. Repeat after more than one rejoin in the same TUI.
  - **Control and state after rejoining.** Another client takes control while the TUI is lost: the TUI watches after rejoining and says so. The game hides input while the TUI is lost: the composer hides it after rejoining. An unfinished line that changed while the TUI was lost shows its current text.
  - Ctrl-Shift-O while scrolled back into an earlier session leaves the view where it is.
  - A page requested just before the session ends is not inserted after reconnecting.
  - Enough output across several reconnects to pass the 10,000-entry cap: the oldest sessions are evicted first, with their dividers, and backfill in the current session still works.
  - **Increment 4:** after three reconnects, earlier sessions fill the cap. Each session sends lines that name it, so the test can tell from the screen which sessions remain. Ctrl-Shift-O in the current session trims the oldest session from its top and inserts the page below the newest divider. After each page, check which sessions and dividers remain: the first earlier session shrinks from its top and disappears with its divider before the second begins to shrink, and so on for the third. Repeat until the earlier sessions are gone, then until "start of history" or "scrollback is full". Repeat in a `backfill-all` build left idle: it trims the earlier sessions and stops when the current session fills the cap or reaches its start. The transcript stays in order throughout, and the retained count never exceeds 10,000. Do the same while scrolled back into an earlier session, and check where the view lands.
  - The kernel is killed with SIGKILL. The status line says the session was lost, and Ctrl-R finds no session and reconnects.
  - Nothing is listening. The failure is shown, and Ctrl-R after the game comes back succeeds.
  - Two TUIs on the same session both press Ctrl-R. One kernel is started, and both end up on it.
  - Cancelling leaves no `ske start` or `ske serve` process and no held lock.
  - `ske list --all` shows two sessions with the name afterwards, and the old one replays to its end.
- `npm run check` at each review boundary. No live MUD.

## Decisions in this plan

Agreed with the user on 2026-12-20, and recorded in [decisions.md](../../decisions.md#2026-12-20-tui-reconnect-and-rejoin).

1. **Reconnecting starts a new session** with the same name, host and port. Decision 27 stands: a session still ends with its connection, and the kernel never reconnects.
2. **Rejoining attaches the TUI again to the same running session,** and is never called reconnecting. The [terms](#terms) are kept apart in code, messages and documentation.
3. **Ctrl-R acts at once,** and the status line says whether it will reconnect or rejoin.
4. **Nothing reconnects by itself.** Automatic reconnecting may come later, with a configuration file. The TUI tries once to rejoin by itself when its socket closes without `bye`, because rejoining opens no connection to the game.
5. **Ctrl-R is offered after any end,** including one that the player chose.
6. **A full-width divider drawn by the TUI separates the sessions.** Older pages are loaded only for the current session, and go between its divider and its first line.
7. **Rejoining never repeats or skips output.** It resumes after the last event shown, up to the scrollback cap, and says how many events it left out beyond that.
8. **Rejoining settles commands in flight** by their request IDs in the missed events, and returns those never accepted to the composer.
9. **The current session comes first in the scrollback.** When the cap is reached, a page of the current session, loaded by hand or automatically, may evict earlier sessions' output, oldest first. Loading stops only at the start of the current session or when it alone fills the cap.
