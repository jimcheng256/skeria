# Phase 3D review — ephemeral broadcast

Draft on refactor/client-protocol after d866c50. [Wire contract](../../docs/client-protocol.md#broadcasting-a-disposable-view).

Keep shared broadcasts. A producer can reach interested readers in one request without maintaining a roster or tracking filter changes. Directed sends remain appropriate when consumers request different sizes or revisions. All field definitions, snapshot ownership, revision ordering, freshness and recovery belong to clients. The kernel validates the envelope and JSON size, routes by address and filters, and manages transport capacity. It keeps no application values or registrations beyond the socket subscription.

Broadcast requires ephemeralBroadcast true in addition to the directed limits. The sender is excluded. Eligible recipients must have completed live delivery and opted into matching messages. Report accepted and skipped counts, including zero matches. Skipped counts only eligible recipients refused for capacity. Counts cannot establish receipt or identify missing readers. Never retry the whole broadcast. A later snapshot or a directed refresh restores the view.

Share the encoded bytes and charge every admitted recipient through completion. Keep the 3C limits. Rotate the starting index per sender among matching peers. This reduces preference for early sockets under sustained pressure with a stable set of subscribers. It cannot guarantee delivery under contention or churn. A 22-reader blocked-write test admits 22, 22, 19 and 0 maximum-payload updates in successive passes, checks who received them and verifies full recovery after draining. Other tests exercise a stalled recipient, sender exclusion, catch-up, filtering, departure, unsubscribe, shutdown, legacy coexistence and disk replay.

## Measurements

Run `npm run build && node test/measure-views.ts --broadcast`. Each row shows medians across five runs with the 2775-byte compact 50 grid, 800 logical snapshots per run, eight per burst. Each active reader must receive all snapshots. Plus adds one paused subscriber. Recorded broadcasts send JSON as text. Individual sends use one directed request per reader. Throughput counts complete logical updates, including acknowledgements and active reader drain. RSS is sampled and may miss brief peaks.

| Readers | Mode | Updates/s | Acquire p50 / p99 ms | Peak kernel RSS MiB | Skipped copies per run |
| --- | --- | --- | --- | --- | --- |
| 0 | Recorded | 1869 | 1.14 / 2.87 | 16.70 | — |
| 0 | Broadcast | 1983 | 1.75 / 3.45 | 7.89 | 0 |
| 0+ | Recorded | 1903 | 1.28 / 2.75 | 17.01 | — |
| 0+ | Broadcast | 1859 | 1.71 / 3.15 | 8.61 | 730 |
| 1 | Recorded | 1541 | 1.58 / 3.52 | 18.39 | — |
| 1 | Broadcast | 1529 | 2.11 / 3.59 | 8.28 | 0 |
| 1+ | Recorded | 1373 | 1.74 / 3.94 | 18.41 | — |
| 1+ | Broadcast | 1648 | 2.48 / 3.54 | 9.01 | 730 |
| 3 | Recorded | 903 | 2.42 / 4.48 | 21.23 | — |
| 3 | Individual | 642 | 2.27 / 3.48 | 9.23 | — |
| 3 | Broadcast | 1517 | 2.79 / 5.08 | 9.14 | 0 |
| 3+ | Recorded | 1149 | 2.23 / 4.66 | 21.23 | — |
| 3+ | Broadcast | 1500 | 2.24 / 3.95 | 9.78 | 730 |

At three readers broadcast delivered 2.36 times the logical updates of individual sends. Acquire p99 rose by 1.60 ms versus individual sends and 0.60 ms versus recorded broadcast. Neither 3B trigger fired. A paused socket can initially absorb writes in system buffers. Its skipped count depends on platform and scheduling. These synthetic timings are review evidence only.
