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
