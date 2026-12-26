# Phase 3E — client snapshot recovery

Draft for review after broadcast f77dfab and the SIGSTOP fixture d7866b6. See the [increment sequence](phase-3.md#revised-3e-increments). These are conventions for the example clients. No kernel change or new wire operation.

## 3E.1 — Complete snapshots

[ViewState](../../examples/view-state.ts) consumes the parsed data of an ephemeral notification. Supply the sender number and delivery mode from the outer kernel notification. A consumer explicitly selects the sender, publisher instance and view. A publisher chooses a new instance ID on startup. Use a shared view ID for a common broadcast or a fresh reader-selected ID when a tailored viewport changes. Discard the binding on disconnect, publisher replacement or resize. Never infer a replacement from an incoming snapshot.

Example refresh request and full reply inside the data field of two directed messages

```jsonl
{"publisher":"instance-a","view":"grid-1","request":"r8"}
{"publisher":"instance-a","view":"grid-1","request":"r8","revision":42,"data":null}
```

A broadcast omits request. Each refresh attempt supplies a fresh application request ID, separate from the IPC acknowledgement ID. Only the latest outstanding request may receive a direct reply. A newer broadcast can arrive first. A delayed older reply cannot roll the view back.

Revisions are nonnegative safe integers scoped to the selected instance and view. A given revision always means the same complete content. Gaps require no replay. No snapshot means unavailable. Explicit null, false, zero and empty collections are valid values. Payload interpretation belongs to the receiving application.

| Receive result | Meaning |
| --- | --- |
| updated | First or newer complete snapshot. Replace the displayed state. |
| confirmed | Matching refresh at the current revision. Renew freshness without redrawing. |
| ignored | Duplicate broadcast, obsolete revision, invalid envelope or mismatched binding or request. Do not renew freshness. |

[Deterministic tests](../../test/view-state.test.ts) cover the above. The caller owns request ID uniqueness and the binding lifetime. Discovery, retries and elapsed time belong to 3E.2. The earlier suspension fixture still uses its minimal reader until integration in 3E.4.

## 3E.2 — Discovery and refresh

The 3E.1 baseline is 1d73647. See the [walkthrough](../../docs/usage.md#refresh-a-disposable-view) and [packaged tests](../../test/ipc-examples.test.ts).

The publisher subscribes to directed demo.refresh requests before advertising demo.snapshot.INSTANCE. Each process chooses a fresh UUID. The reader subscribes to demo.snapshot and checks status after live and before every refresh. It selects the first matching hint in roster order. This example assumes a single logical producer. Topic hints aid discovery and do not authenticate a peer. Both the selected client number and the advertised instance must match. Discard the old state on replacement, absence or socket loss.

Each attempt has its own request UUID. The IPC ID only identifies the operation. A queued acknowledgement cannot confirm state. A matching directed snapshot updates or confirms the view. Broadcasts can update the value but never postpone refresh. This handles loss of the last change before a quiet interval. Both sides require the ephemeral capabilities. No fallback to recorded text.

Allow one second for a snapshot and five seconds for a roster response. Retry after 250 ms, doubling up to five seconds across failures and reconnects. Only a successful directed refresh resets the delay. The reader retries indefinitely at bounded frequency while the socket or publisher is absent. It uses one outstanding refresh at a time. The publisher exits on session loss and must be restarted for the next session.

The synthetic counter demonstrates late discovery, unchanged confirmation, a silent mutation, a dropped initial refresh, publisher replacement and a new kernel at the same path. Restart tests exposed a blocked readline iterator on local socket destruction. Closing the iterator on socket close lets the publisher quit and the reader reconnect. The examples intentionally leave viewport sizing to 3E.3 and clock-driven freshness and rendering work to 3E.4.

## 3E.3 — Independent grid requests

Draft decision for review. Use stateless directed reads after a shared revision announcement. See the [walkthrough](../../docs/usage.md#request-independent-grids), [grid functions](../../examples/view-grid.ts) and [integration test](../../test/ipc-examples.test.ts). This extends the uncommitted 3E.2 examples.

The common counter snapshot doubles as an invalidation for grids. A grid reader tracks the highest announced revision for its selected publisher. It requests a complete grid with a fresh request ID and its own size. One refresh can cover several announcements. When an announcement overtakes a request, the reader can fetch again immediately. If the publisher repeatedly returns older data than it already advertised before a request, back off. Periodic revalidation still covers loss of the final announcement. Resize discards the old binding and assigns a fresh view ID even if a reader returns to an earlier size. The demo uses 1–128 cells per axis, one ASCII digit per cell. These are example limits.

| Approach | Work per change with N active readers | Lifetime and recovery |
| --- | --- | --- |
| Stateless | One shared counter broadcast plus up to N roster reads, N directed requests and N directed snapshots for an isolated change. Idle refresh also requests full rows. | No registration state. Detachment stops new requests. A missed invalidation is repaired at the next refresh. |
| Registrations with expiry | N tailored pushes after registration, plus renewals and any shared counter broadcast. Avoids a fetch round trip. | Must track dimensions and ownership, expire departed readers, handle in-flight resizes and restore registrations after restart. Loss still requires revalidation. |

The registration alternative is a design comparison, not a measured implementation. Start stateless because it handles the target reader count without lifecycle bookkeeping. Revisit if measured refresh traffic or fetch latency warrants leases. The publisher holds at most one delayed response only when the operator enables the hold test command.

The fixture starts at zero generated grids. Two readers request 40 × 40 and 50 × 50. A held 35 × 22 reply arrives after rapid resizes ending at 42 × 19. Both readers fetch revision 2 at their own dimensions. The second reaches revision 3 after the first quits. A change after both detach generates no new rows, and a fresh reader receives revision 4. These checks use a 60-second periodic interval so a missed invalidation cannot silently pass through a periodic fetch within the test timeout.

## 3E.4 — Rendering and freshness under backpressure

Draft for review. [Display](../../examples/view-display.ts), [manual clock tests](../../test/view-display.test.ts), [suspension tests](../../test/suspended-view.test.ts).

Keep the latest accepted snapshot in ViewState and a single pending frame in ViewDisplay. A first update schedules a draw 50 ms later. Additional updates replace that pending frame without moving the draw deadline. The reader keeps consuming the socket. This limits snapshot draws to 20 per second per active binding. Diagnostic lines remain independent. Reset cancels the pending draw and freshness deadline on resize, replacement, absence and socket loss.

The example labels a new binding Initializing. A directed refresh for the active request that catches up to the known revision establishes Current. Freshness expires after one refresh interval plus the one-second response allowance. Without a new confirmation the reader reports Stale and can still display its last known data. Only a successful refresh renews freshness, including an unchanged reply. Broadcasts received after a pause may be old. Loss of the socket or publisher marks the view Unavailable. These choices are client policy.

Keep the basic transport-only suspension tests from d7866b6. Two additional tests suspend the runnable counter reader itself on a private kernel. The fixture publisher advertises a topic and answers the initial request. After saturation and SIGCONT it drops the next refresh, waits for Stale, and responds to a fresh retry. A healthy subscriber receives the last broadcast while the stopped reader misses it. No subsequent broadcast repairs the gap.

In a sample run eight broadcasts produced one backlog draw. Eight unsolicited directed updates produced zero because they lacked a matching application request. Both cases returned to Current and displayed revision 18 through a directed response on the original socket. Real draw counts vary with scheduling. The controlled clock verifies the rate, latest-frame selection, unchanged confirmations and timer cancellation deterministically. No kernel queue replacement is needed for this example.
