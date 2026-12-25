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
