# Phase 3B — grid sizing and v1 baseline

Draft for review on refactor/client-protocol, a17eb6d plus the workspace preview and 3A greeting. Run `npm run build && node test/measure-views.ts` under Node 26 on macOS. Uses a fresh temporary world and loopback game per sample. No user history. Keep timings out of CI.

## Offline size comparison

Each tuple is serialized data / directed request / outgoing notice in UTF-8 bytes without LF, using the [3C example](phase-3.md) envelopes. Sparse grids populate every tenth cell. Verbose objects omit blanks. Compact rows use one ASCII index per cell and an eight-entry palette including multibyte glyphs, quotes and backslashes. Both carry dimensions, revision and a label. Rich styles, arbitrary labels per cell and real game data remain unmeasured. These are examples, not a kernel schema.

| Side | Sparse objects | Dense objects | Palette rows, either density |
| --- | --- | --- | --- |
| 40 | 4657 / 4741 / 4740 | 45905 / 45989 / 45988 | 1845 / 1929 / 1928 |
| 50 | 7259 / 7343 / 7342 | 71931 / 72015 / 72014 | 2775 / 2859 / 2858 |
| 128 | 48303 / 48387 / 48386 | 482163 / 482247 / 482246 | 16895 / 16979 / 16978 |

All compact requests fit 64 KiB. Dense 50 needs more with objects. Dense 128 objects fit a trial 512 KiB frame but exceed a trial 256 KiB data cap. The framing tests exercise both limits offline and the real service at 64 KiB. A framing overflow can close the connection. A valid frame exceeding an operation limit should return an error and leave the connection usable.

## Running kernel

One exploratory run. Each row uses 100 bursts of eight recorded broadcasts, with an independent acquire/release pair per burst. Measure acquire round trip, including local scheduling. Wait for all posted replies per burst and drain active readers at the end. Control text is 90 bytes. Grid text is the 2775-byte compact 50 grid serialized inside a v1 string, with extra JSON escaping on the wire. A plus adds one paused subscriber after live. The sender does not subscribe.

| Text | Readers | Posts/s | Acquire p50 / p99 ms | Peak RSS MiB | Active lag |
| --- | --- | --- | --- | --- | --- |
| Control | 0 | 5224 | 1.06 / 2.20 | 8.31 | — |
| Control | 0+ | 4802 | 0.27 / 2.29 | 8.67 | — |
| Control | 1 | 3837 | 0.29 / 2.03 | 9.49 | 8 |
| Control | 1+ | 3420 | 0.30 / 2.68 | 9.93 | 8 |
| Control | 3 | 2471 | 0.32 / 3.07 | 12.13 | 8 |
| Control | 3+ | 2452 | 0.32 / 3.41 | 12.39 | 8 |
| Grid | 0 | 1558 | 1.33 / 2.69 | 16.84 | — |
| Grid | 0+ | 1565 | 1.39 / 3.61 | 17.29 | — |
| Grid | 1 | 1209 | 1.96 / 4.37 | 18.50 | 10 |
| Grid | 1+ | 1187 | 1.92 / 4.32 | 18.56 | 12 |
| Grid | 3 | 679 | 2.76 / 11.16 | 21.01 | 15 |
| Grid | 3+ | 746 | 2.71 / 9.70 | 20.98 | 11 |

Initial RSS was 7.40–7.54 MiB. Sample kernel RSS via ps with 10 ms between samples. Short peaks can be missed. Sender writableLength peaked at 0 bytes for controls and 17922 for grids after bursts. Active lag is the largest sent minus received count per active reader at burst boundaries, including messages still in transit. Paused peers consume no events in the harness. Neither metric exposes kernel queue depth. Journal subscriptions can catch up from storage. Ephemeral delivery needs its own byte counters and high-water tests in 3C. These measurements cannot predict its performance.

## Proposed limits for review

- Keep 65536 bytes per request and start at 32 KiB serialized ephemeral data, leaving ample room for metadata. Advertise both limits once implemented. Revisit after measuring real styled charts.
- Across 32 sockets, held input content grows from 2 to 16 MiB at the trial frame size. Joining fragments can temporarily double those bytes. Fragment objects, backing buffers, parsed values, runtime overhead and OS buffers are additional. These are content bounds, not process memory caps.
- Copying the count-only notice policy to 256 KiB updates would permit 32 × 256 × 256 KiB = 2 GiB of distinct queued payloads before envelopes. Even 32 KiB permits 256 MiB. Instead cap encoded ephemeral output including LF and in-flight writes at 128 KiB per recipient and 2 MiB total, retaining the notice count ceiling. Reject excess before enqueue, release charges on write or close, and let publishers retry with the latest view. Keep ordinary replies independent.
- Repeat the v1 control and grid workloads alongside the new path, directed first and fan-out if adopted. Compare medians of five runs per scenario. Investigate p99 acquire increases above 2 ms relative to matched v1 traffic or absolute p99 above 10 ms. One existing grid result already crosses 10 ms. Treat these as review triggers, not deterministic failures.
