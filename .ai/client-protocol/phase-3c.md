# Phase 3C review — directed disposable updates

Implemented on refactor/client-protocol, pending review. See the [wire contract](../../docs/client-protocol.md#sending-a-disposable-view) and [baseline](phase-3b.md). No schema, record version, request limit or operation count change.

- Require a positive opt-in on the running subscription and a matching message filter. The live batch must finish writing before acceptance. Recheck the socket and subscription on every post. The sender receives queued, unknown-client, not-ready or backlog for well-formed requests.
- Data is JSON only. Keep durable structured messages deferred. The new reserved fields are significant even for legacy callers that previously supplied extra fields. Omit ephemeral outside this path and omit data on recorded messages.
- Reserve exact encoded notice bytes through completion. Limit ephemeral writes independently to 256 per peer, 128 KiB per peer and 2 MiB total. Each payload gets 32 KiB. Yield after every 32 ephemeral attempts per socket. The sender never waits on another socket. Unsubscribe stops admission and the existing ordered writer puts the acknowledgement after earlier frames. Failed writes release capacity and close the failed peer.
- The receiver must tolerate loss and recover from application state. No state transitions, command input or journal position may depend on delivery. Existing clients require no opt-in.

## Measurements

Run `npm run build && node test/measure-views.ts --directed`. Five runs per row with the 3B compact 50 grid, one active recipient, 100 acquire/release pairs and 800 updates per run. Medians of per-run results on this machine. The recorded comparison broadcasts JSON as text. The directed path sends structured data only to the active reader. A plus means a second, paused subscriber is present. Only the broadcast targets it. Saturated directed recipients are covered separately by deterministic tests.

| Delivery | Posts/s | Acquire p50 / p99 ms | Peak kernel RSS MiB | Sender queued bytes | Active lag |
| --- | --- | --- | --- | --- | --- |
| Recorded | 1389 | 1.67 / 3.96 | 18.24 | 17922 | 10 |
| Directed | 1632 | 2.85 / 3.64 | 8.27 | 17112 | 8 |
| Recorded + | 1358 | 1.76 / 4.27 | 18.88 | 17922 | 10 |
| Directed + | 1579 | 2.87 / 3.61 | 8.64 | 17112 | 8 |

Median acquire time increased by about 1.2 ms. Neither p99 review trigger fired. RSS sampling misses short peaks. No conclusion about live gameplay or fan-out cost follows from this synthetic workload.

The service harness blocks writes to test count and byte limits, aggregate recovery after disconnect, successful drain and control takeover. The packaged test checks legacy coexistence and saved replay. For 3D, weigh the need for a shared topic against the cost of handling independent slow subscribers. Distinct viewports already have a directed delivery path.
