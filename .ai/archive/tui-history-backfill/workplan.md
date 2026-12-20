# Workplan: load older history in the TUI

Complete and archived · [Handoff](../../handoff.md) · [Client protocol](../../../docs/client-protocol.md)

## Commits

| Increment | Commit |
| --- | --- |
| Workplan | `a6cf93c` |
| 1. Protocol and storage | `adddc77` |
| 2. TUI integration | `ae7615b` |
| 3. Automatic backfill | `fe7cca1` |
| 4. Deferred insertion experiment | `878b790` |
| 5. Restore immediate insertion | `45bd9c7` |

The completed TUI loads older history on request by default. The two internal automatic modes use immediate insertion. The deferred insertion experiment and its results are preserved below.

## Goal

From an attached `ske play` screen, load earlier output from the same session while new output continues arriving. Keep the line the player is reading at the same screen position when older output is inserted. Keep the composer, draft and command grant active while loading.

Start with an explicit load action, one page at a time, and show loading, failure and the start of history in the status line. Use Ctrl+Shift+O as the proposed binding. Page Up and the mouse wheel keep their scrolling behavior. Search includes the pages already loaded. Automatic loading follows in a separate increment. Reconnect, browsing other sessions and full-history search are outside this workplan.

## Proposed protocol

```jsonl
{"v":1,"id":"older-1","op":"history","before":4210,"limit":200,"kinds":["line","input"]}
{"v":1,"id":"older-1","type":"history","session":"…","before":4210,"nextBefore":4010,"items":[]}
```

The empty example page means none of the requested kinds matched in the covered range. Each item is either `{"type":"event","event":{…}}` or the existing gap shape. Items are in ascending sequence order. The reply covers `[nextBefore, before)`; use `nextBefore` as the next exclusive cursor. A value of 1 means the start of history. A gap crossing the boundary is clipped to the page. Gaps are included regardless of the kind filter.

`kinds` is optional and follows `subscribe` exactly. Omit it to include all event kinds. When present, it must be a nonempty array of known event kinds, and an event matches if its kind appears in the array. Reuse the same validator for both requests.

### Bounds

| Limit | Proposed behavior |
| --- | --- |
| Cursor | `before` is required and must be a safe integer from 1 through the running session's `latest + 1` at request intake. Out-of-range positions return `bad-position`. At 1, return an empty page with `nextBefore: 1`. |
| Items | `limit` defaults to 200, with an allowed range of 1–500. Each matching event or gap counts as one item. Invalid values or kinds return `bad-request`. |
| Scan | Examine at most the 2,000 sequence positions immediately below `before`. Return the newest fitting suffix of that window. An empty filtered page still advances. |
| Reply size | Target 256 KiB of encoded JSONL including the envelope. If the newest item alone exceeds it, send that item by itself so a legal large record remains readable and the cursor advances. |
| Concurrency | One pending history request per client connection, including its reply write. A second returns a correlated `history-busy` error. No subscription or grant is required. |

Support only the session served by that socket and omit a session selector. The response includes the session ID. An I/O failure returns a correlated `storage-failed` error and the client can retry the same cursor.

### Implementation

- Extend the existing memory/disk history reader with an upper sequence bound. Scan the fixed window forward because both readers already work in that direction. Retain the newest suffix under the item and encoded-byte limits. When dropping an older item, advance the covered start past its ending sequence. Filtered-out records within the retained range still count as covered.
- The position budget bounds logical reads. Disk reads can additionally enumerate the session's segment names and parse the prefix of the first segment before the requested range. Reuse that path and measure it with a multi-segment fixture.
- Run page assembly as a tracked background task. The request loop currently awaits each handler, so a synchronous history handler would delay commands on that socket. Yield periodically while scanning, check cancellation between batches, and use the existing serialized writer for the completed reply. One write already in progress can delay another on the same socket. Stop pending history work on client disconnect or kernel shutdown.
- Treat each reply as historical data. Page items use the transcript renderer without entering the live handlers for ECHO, control or the unfinished line. Nothing is added to the journal or sent upstream.

### TUI behavior

- Seed the cursor from the first received event sequence or gap start, including events that produce no visible row. If initial catch-up delivers neither, use `subscribed.through + 1` when `live` arrives. Enable loading after initial catch-up so the cursor is settled.
- Send the same kind filter as the live subscription. Advance the cursor after a successful page, including an empty one. The next key press fetches the next page. During a load, ignore repeated presses. After an error, keep the cursor for retry.
- Match the reply to the pending request ID. Ignore stale or unrelated replies and keep waiting for the active request. For a matching ID, require the active session, the requested `before` and a safe integer `nextBefore` in `[1, before)`. The TUI never requests a page at `before: 1`. Treat a mismatch as a failed load: show an error, clear the pending request, and leave the transcript and cursor available for retry.
- Validate the page before rendering or inserting anything. Require an `items` array within the requested item limit. Each item must be an event with the active session and a valid sequence, or a gap with valid inclusive bounds and a known reason. Require their positions to be strictly ordered, nonoverlapping and inside `[nextBefore, before)`. Filtered positions can be absent. Reuse existing event parsing and rendering where possible. If an item is malformed or cannot be rendered, fail the whole page and keep the cursor for retry.
- Route an `error` for the pending history ID to the load action, showing its message in the status line. Keep other replies and errors on their existing handlers. A socket closure clears the pending load and follows the normal session-end behavior. The first version waits for a matching reply or socket closure without adding a separate page timeout.
- Add a prepend operation to the virtual list. Immediately before insertion, capture the current top entry and wrapped row, then restore that entry and row at their new position. If the user returned to following the end while the request was in flight, keep following. Keep the unfinished line at the end.
- Use the existing status line for loading, failure and start-of-history feedback. Once the kernel has closed, keep the loaded transcript available and disable further loads.
- Add a TUI-local `maximumScrollbackEvents` constant, initially 10,000. Count retained transcript entries derived from events or gap notices, one per entry regardless of wrapping. The unfinished tail and status line use separate slots. This cap is independent of the initial `--last` request and the wrapped-row cache.
- When live output would exceed the cap, evict the oldest entries and keep the viewport anchored if its top entry survives. If that entry is evicted, move to the oldest retained entry. Advance the older-history cursor to the new retained boundary when evicting entries.
- Backfill uses only available scrollback capacity. If live output fills some of that capacity while a page is pending, insert only the newest entries that fit. Advance the cursor only across the portion retained or scanned without a displayable entry, so skipped older entries can still be fetched. At capacity, show that scrollback is full for a manual request and pause automatic loading. Loading older history at capacity by replacing newer output is outside this increment.

### Automatic backfill

The TUI-local `historyBackfillMode` selects one of three values and defaults to `off`. The manual action works in every mode. Separate measurement builds can override the variable at bundle time.

| Mode | When to fetch the next page |
| --- | --- |
| `off` | On manual request only. |
| `backfill-at-top` | When the viewport is settled at the top and the player is scrolled back. Recheck after each page. A visible prepend normally moves the old anchor away from the top. If the page adds no visible rows and the viewport is still eligible, continue from the advanced cursor. A short transcript that is still following the live end does not trigger this mode. |
| `backfill-all` | After at least 500 ms with no user input and no live event that updated the output area. Start a fresh 500 ms interval after each completed page so insertion and rendering have time to settle before the next fetch. Continue toward the start of history during idle periods, regardless of scroll position. |

Both automatic modes use the same page cursor, bounds, viewport anchoring and one-request limit as manual loading. `backfill-all` resets its idle timer on input and on live output changes, including a changed tail. Status-only redraws do not reset it. Activity while a page is in flight postpones the next request. Apply a completed page using the viewport state at insertion time.

Stop scheduling when the page cursor reaches 1 or the session screen closes. On a page error, pause automatic loading and show the existing failure notice. A successful manual retry resumes the selected mode. Use one timer for idle scheduling and clear it on screen teardown.

The page bounds limit each request. The scrollback cap bounds retained entries across requests, including in `backfill-all`. Measure memory and insertion cost at the cap on a long fixture before reviewing this mode.

## Increments

1. **Protocol and storage.** Agree on the page shape, bounds and invalid cursor behavior. Implement bounded reads using the existing memory and disk history paths, then expose the request and update `docs/client-protocol.md`. Review the protocol and test results before integrating the TUI.
2. **TUI integration.** Track the oldest scanned position independently of the rendered rows. Route page replies by request ID, insert older output into the virtual list, and preserve the viewport anchor across wrapping and live appends. Add the load action, scrollback cap and status feedback. Status notices rendered into the transcript also use one entry each. Document the key in `docs/usage.md`. Review the behavior in the packaged TUI.
3. **Automatic backfill.** Add the three local modes with `off` as the default. Reuse the manual page path and add scroll or idle scheduling. Review responsiveness and memory use on a long session before considering any change to the default.
4. **Defer automatic insertion during activity.** In both automatic modes, check for user input, live transcript changes, or viewport changes between request and response. If the latest activity was less than 500 ms ago, hold the page and wait for 500 ms of quiet. Use the existing timer to recheck the deadline. Status-only draws do not extend it. Keep only one page in flight or held, and defer validation and rendering with insertion. Apply the page against the current viewport and available capacity. A manual load applies a held page immediately. Screen closure discards it. Compare with immediate insertion before deciding whether to keep the change.
5. **Restore immediate insertion.** Remove the deferred page buffer, insertion timer and build option from the TUI. Preserve the experiment and its tests in `878b790`. Retain the overlapping-output fixture for immediate insertion and add a regression test that applies a reply without waiting after activity in both automatic modes. Check that production source, build scripts and dependencies match Increment 3 (`fe7cca1`), then run the runtime and packaged checks and exercise both modes with the overlapping-output fixture.

Confirm each increment and its review boundary before implementation. Leave each increment uncommitted for review unless directed otherwise.

## Verification

- Service tests for exclusive bounds, filtered pages without matches, adjacent pages without overlap or omissions, gaps crossing a page boundary, memory and disk reads, invalid requests, and response limits. Verify that live output and a command response can arrive while a page is pending.
- TUI tests for keeping the same wrapped row visible after a prepend, preserving a draft, preventing duplicate requests, and handling start of history, errors and incoming live output during a load.
- In Increment 2, add explicit request-parsing unit tests for missing and string-valued `before`, a fractional `limit`, and acceptance of `limit: 500`. Add TUI reply-handling unit tests for stale or unrelated IDs, a mismatched session or `before`, and a stalled or invalid `nextBefore`. Verify that a valid reply can still complete the active request after a stale reply, and that an invalid reply for the active request leaves the transcript and cursor intact for retry.
- Test a malformed `items` array, out-of-range or unordered items, overlapping gaps, and a later invalid item after a valid one. Confirm that none of an invalid page is inserted. Also test a correlated protocol error and socket closure during a pending load.
- Automatic backfill tests for the default, reaching and leaving the top, empty pages, the 500 ms idle window, input and live output resetting it, manual retry after failure, and timer cleanup. Verify that history loading stays single-flight in all three modes.
- Cover reaching capacity during an in-flight fetch, live eviction, the cursor after partial insertion, and the viewport when its anchor survives or is evicted.
- At the Increment 2 review, reuse the local fixture server and pretend terminal in `test/tui.test.ts`. Its 20,000-line styled burst already exercises typing under load. Pair that workload with plain output like the fixture in `test/kernel.test.ts` and a longer styled case that wraps. Sample RSS of the TUI process using the method in `test/measure.ts`, before backfill, at the 10,000-entry cap and after further live output causes eviction. Report peak and settled RSS, confirm the retained count, and check that the composer and viewport stay responsive while pages are inserted. Use these results to review the starting cap before Increment 3.
- At the same checkpoint, measure live output latency from fixture send to visible render, keystroke-to-visible-draft latency, and submitted-command latency from Enter to receipt at the fixture. Compare runs with manual backfill idle and with pages being loaded concurrently. Measure each page from request to reply and from reply to visible insertion, with both memory-resident and disk-backed history. Report the median and tail latencies with sample counts.
- At the Increment 3 review, repeat the same workload in `off`, `backfill-at-top` and `backfill-all`. Measure time from reaching the top or the last qualifying activity to the first automatic request, request and insertion times per page, and elapsed time and page count to reach the start of history or the cap in an idle run. For `backfill-all`, report the intentional idle waits separately from page work. Run a mixed workload with live output and typing to check that new activity postpones idle fetches and to compare live latency across modes.
- At the Increment 4 review, compare immediate and deferred insertion in both automatic modes using the wrapped workload. Deliver a received page during a live burst while the user scrolls or types. Measure visible output, draft and command latency alongside reply-to-insertion delay. Test that quiet replies apply immediately, activity after receipt extends the quiet deadline, and the pending page survives scroll changes and respects capacity when applied. Cover forcing a held page by hand and discarding it on close.
- Run `npm run check` at each implementation review boundary with local fixtures.

## Increment 2 measurements

Run `npm run build` and `node --test test/measure-tui-history.ts`. Each workload starts a local game, saves 20,000 synthetic lines, opens the packaged TUI at its default initial history size, and loads to the 10,000-entry cap. A Unix socket relay timestamps requests and replies and holds each reply until the terminal has drawn the loading notice. Fetch timing excludes that hold. Insertion timing runs from forwarding the page to observing the updated terminal, with 5 ms polling. The relay estimates the memory/disk boundary from journal accounting and labels pages near it separately.

| Workload | Pages | Initial RSS (MiB) | At cap (MiB) | After 500 live evictions (MiB) | Peak sampled (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain | 45 | 7.8 | 16.0 | 16.0 | 16.0 |
| Styled | 45 | 7.6 | 14.7 | 14.7 | 14.7 |
| Wrapped styled | 45 | 8.6 | 21.8 | 21.9 | 21.9 |

Latency pairs are p50/p95 in milliseconds. Each liveness cell uses eight probes per condition. These are terminal-visible timings for output and drafts, and fixture receipt timings for commands.

| Workload | Live output, idle → paging | Draft, idle → paging | Command, idle → paging |
| --- | --- | --- | --- |
| Plain | 16.6/22.6 → 16.4/20.6 | 16.2/17.7 → 11.2/16.7 | 1.4/1.7 → 1.1/1.5 |
| Styled | 16.1/21.6 → 16.3/20.7 | 16.6/17.2 → 15.3/16.7 | 1.4/1.7 → 1.3/2.4 |
| Wrapped styled | 16.9/22.3 → 15.4/22.1 | 17.3/20.5 → 10.9/16.9 | 1.4/1.7 → 2.6/6.9 |

| Workload | Memory fetch | Disk fetch | Crossing fetch | Memory insertion | Disk insertion | Crossing insertion |
| --- | --- | --- | --- | --- | --- | --- |
| Plain | 29.6/32.6 (29) | 110.8/123.0 (4) | 132.7/148.2 (12) | 26.0/28.5 | 27.6/28.6 | 28.9/32.8 |
| Styled | 46.5/50.1 (7) | 193.0/251.3 (26) | 118.3/252.5 (12) | 22.9/23.4 | 22.9/28.8 | 21.6/26.5 |
| Wrapped styled | No samples | 238.2/299.4 (35) | 185.0/281.3 (10) | No samples | 44.1/49.4 | 33.5/44.0 |

Parentheses show the sample count for both fetch and insertion. The scripted manual runs reached the cap in 4.7, 8.7 and 13.0 seconds respectively, including the liveness probes and relay holds. Keep 10,000 as the starting cap for Increment 3 and repeat the liveness measurements there. These are synthetic fixtures with eight liveness probes per condition, so use the observed ranges when comparing modes.

## Increment 3 measurements

Run the same fixture for `off` with the normal build. For each automatic mode, use a separate TUI bundle so the regular build remains manual:

```sh
for mode in backfill-at-top backfill-all; do
  tjs bundle --log-level=warning $(sh scripts/pi-tui-aliases.sh) \
    '--define:BUILD_VERSION="measurement"' "--define:BUILD_HISTORY_BACKFILL=\"$mode\"" \
    src/main.ts "dist/ske-$mode.js"
  tjs compile "dist/ske-$mode.js" "dist/ske-$mode"
  SKERIA_MEASURE_MODE="$mode" SKERIA_MEASURE_TUI="$PWD/dist/ske-$mode" \
    node --test test/measure-tui-history.ts
done
```

The at-top run scrolls to the top of the loaded transcript for each page. The idle run sends a live tail and types and clears a draft before the first request. Both pulses occur before the previous idle deadline. The fixture verifies that at least 500 ms elapse after the final key before the first request, and after each forwarded reply before the next request. Reply timing stops when the relay receives the reply. Insertion timing starts when the relay forwards it.

All nine runs reached the cap in 45 pages. Ranges span the plain, styled, and wrapped styled workloads. Trigger time begins at the manual key, the scroll-to-top key, or the last activity for the first idle fetch. Subsequent idle trigger times include delivery and application of the previous reply before the quiet interval starts.

| Mode | First trigger (ms) | Per-page trigger p95 (ms) | Time to cap (s) | Peak sampled RSS (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Off, manual | 0.6–0.7 | 0.7–15.7 | 4.7–13.4 | 15.0–21.4 |
| At top | 14.9–27.4 | 15.3–27.4 | 4.9–13.9 | 14.7–21.2 |
| All, idle | 501.4–502.2 | 518.5–535.5 | 27.1–35.8 | 14.1–19.3 |

The idle schedule accounts for 22.5 seconds of intentional waits across the 45 requests. The cap timings also include the mixed input/output probe, relay holds and test driver overhead.

| Mode | Memory fetch p95 (ms) | Disk fetch p95 (ms) | Page insertion p95 (ms) | Live output p95 while paging (ms) | Draft p95 while paging (ms) | Command p95 while paging (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Off, manual | 30.1–51.8 | 133.6–357.3 | 22.4–55.6 | 17.7–21.5 | 16.6–17.2 | 1.6–6.2 |
| At top | 31.6–47.6 | 121.2–335.6 | 22.6–50.0 | 16.6–17.5 | 16.9–17.3 | 2.1–7.1 |
| All, idle | 36.8–51.9 | 131.9–334.6 | 16.6–39.1 | 16.9–18.5 | 11.4–17.5 | 1.6–7.2 |

Each mode had 36 memory fetch samples, 65 disk fetch samples, and 34 samples near the boundary, classified using the same journal estimate as Increment 2. There were eight baseline and eight paging liveness probes per mode and workload. The wrapped styled workload produced the largest change in idle-mode command timing, from 1.4 ms to 7.2 ms p95. Idle-mode live output p95 while paging was 16.9–18.5 ms, with a baseline of 21.2–21.3 ms. Keep `off` as the default and 10,000 as the scrollback cap.

## Increment 4 measurements

To reproduce the experiment, build from `878b790` and repeat the wrapped styled workload for both automatic modes. Use the same separate build command as in Increment 3, adding `--define:BUILD_DEFER_HISTORY_INSERTION=true` for the deferred build and `--define:BUILD_DEFER_HISTORY_INSERTION=false` for its control. Set `SKERIA_MEASURE_INSERTION` to `deferred` or `immediate` and pass `--test-name-pattern='^wrapped styled$'` to the benchmark. Each run stops after 24 pages.

With a page pending, the test returns to the live end and types a draft. The relay releases the reply in the same turn as a 40-line burst. The test alternates between appending another character and submitting the command as the reply arrives. Output and insertion each have 24 samples per condition. Draft and command each have 12. Values are p50/p95 milliseconds.

| Mode | Policy | Live output | Draft | Command receipt | Reply to insertion |
| --- | --- | ---: | ---: | ---: | ---: |
| At top | Immediate | 66.6/72.7 | 5.8/11.5 | 5.8/6.8 | 66.4/72.4 |
| At top | Deferred | 52.7/55.7 | 5.5/10.7 | 5.9/7.5 | 579.4/585.6 |
| All | Immediate | 65.0/70.5 | 5.2/5.9 | 6.4/7.6 | 64.7/70.3 |
| All | Deferred | 47.2/50.3 | 5.1/6.1 | 6.1/7.5 | 570.0/577.5 |

Peak sampled RSS was 16.7–17.2 MiB across the four runs. Deferral reduced live-output p95 by 17–20 ms in this workload, with draft and command p95 changing by less than 1 ms. It added about 0.51 seconds to page insertion p95. In the experimental commit, deferral was opt-in through the build define.

The user decided the live-output improvement did not justify the extra insertion delay. Increment 5 restored immediate insertion. [Decision record](../../decisions.md#2026-12-20-tui-history-insertion)

## Increment 5 verification

Production source, build scripts, dependencies and public documentation match `fe7cca1` exactly. `npm run check` passed, including the unit test that applies a page immediately after activity in both automatic modes, then checks the next request against that mode's existing trigger.

The packaged overlapping-output fixture passed 24 pages in each automatic mode. Its reply-to-insertion p95 was 83.6 ms at top and 67.2 ms in idle mode, compared with 72.4 ms and 70.3 ms in the Increment 4 immediate controls. To repeat the fixture with the current code, use the Increment 3 mode builds, set `SKERIA_MEASURE_OVERLAP=1`, and pass `--test-name-pattern='^wrapped styled$'` to the benchmark.
