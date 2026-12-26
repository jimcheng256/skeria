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

## 3E.5 — Compatibility checkpoint and extraction review

Draft for review, 25 December 2026. This checkpoint covers view transport and existing consumers. The Phase 3G matrix still needs the conditional authority path and a final pinned test driver. See [the walkthrough](../../docs/usage.md#refresh-a-disposable-view), [wire contract](../../docs/client-protocol.md#sending-a-disposable-view) and [remaining increments](phase-3.md#3f--make-borrowing-conditional-at-the-point-of-transfer).

### Revisions and fixtures

| Component | Revision |
| --- | --- |
| Skeria checkpoint A | `97d995b7bf32d1df4280c027d5f1343f662e3f73` |
| View candidate | `c28647256ac7ffc3c6e7b0a1e5e0afc9cfba511a` |
| Lost Souls with embedded client code | `2a2759e3636a60520a9106888d255c79f8e95499` |
| Atelier baseline design | `afb8fa7` |

Milestones on refactor/client-protocol are 3A b919768, 3B 6dcbc15, 3C d866c50, 3D f77dfab, suspension d7866b6, 3E.1 1d73647, 3E.2 7882dd1, 3E.3 0383fc2 and 3E.4 c286472. The workspace preview is 2bbb135. The 3E.5 additions are test drivers and notes only. Use the driver from the revision containing this section for reproduction. The installed CLI was never selected.

Darwin 25.6.0 x86_64, Node 26.15.1, npm 11.21.3, txiki.js 26.11.0. Fresh local clones reused existing node_modules via symlinks. No fresh installation or package distribution was tested. SHA-256 of package-lock.json in both Skeria clones was `912e6df34dc0b0363681e224e0c6fa1441516e4a557e8bccbd61545f85bb9fd1`. Lost Souls was `d9a0880d078147314e0b5605ced0f253416af3a4cebfbc4a9af44347d750b5e4`. Only local synthetic fixtures were used.

### Reproduction

Use sibling checkouts named old, skeria and skeria-lostsouls at the revisions above. Copy the two 3E.5 test files into the candidate test directory for the additional checks. Run from the parent directory.

```sh
set -e
(cd old && npm run build && dist/ske version)
(cd skeria && npm run check && dist/ske version)
(cd skeria && SKERIA_BASELINE="$PWD/../old" node --test test/view-compatibility.ts)
for kernel in old skeria; do
  export LOSTSOULS_TEST_SKE="$PWD/$kernel/dist/ske"
  node -e 'const b=require("node:fs").readFileSync(process.env.LOSTSOULS_TEST_SKE); for(const s of ["offer-commands","offer-completions","start-activity","has control for now"]) require("node:assert")(b.includes(s))'
  (cd skeria-lostsouls && npm run check)
done
```

The [mixed-version driver](../../test/view-compatibility.ts) checks binary version strings against both Git revisions. An exploratory run found a stale local 1d73647 binary. Rebuilding and checking both versions before running prevents accepting that pairing by mistake. The version stamp alone cannot prove a clean tree. Use isolated checkouts and recorded lockfiles as well.

### Measured results

| Kernel | Client or check | Evidence |
| --- | --- | --- |
| A | Lost Souls 2a2759e | 447 passed, zero skipped. All four feature probes present. |
| Candidate | Lost Souls 2a2759e | 447 passed, zero skipped. Same probes including lending. |
| Candidate | Candidate Skeria | Clean candidate passed 37 runtime files and 149 packaged tests. Includes two simultaneous viewports, stale replies, actual suspension, idle repair and the independent disk replay fixture. |
| A | Candidate examples and CLI | Status read the existing session. Both view programs visibly refused unsupported delivery. Roster and latest sequence unchanged. The ordinary messaging example posted successfully. |
| Candidate | A example and CLI | Status read the existing session. The old messaging example reached live and posted successfully. |
| Both | Both CLIs | For each kernel's fixture, both CLIs produced byte-identical replay JSON from the same saved session. No extra upstream input observed. These are separate sessions with distinct IDs. |

With the 3E.5 tests added, the full Skeria check passed formatting, lint, type checking, build, 37 runtime files and 150 packaged tests with zero skips. Both opt-in mixed-version cases passed separately.

The [greeting test](../../test/view-greeting.test.ts) checks both programs against missing, directed-only and malformed support and observes zero bytes written on all six sockets. This supplements the real baseline refusal checks. The matrix checks CLI status and replay, not an interactive cross-version TUI rejoin. No observer or separately installed core exists yet. The existing Lost Souls tests do not prove observer parity or equivalence on private transcripts.

### What to carry forward

| Owner | Suggested first boundary | Evidence and limits |
| --- | --- | --- |
| Kernel | Keep ordered evidence, routing, opt-in, capacity accounting and grant validation here. | Directed frames and shared broadcasts suffice for these examples. Keep topic names, schemas, view identities and revision rules in clients. |
| Core transport | Extract existing Lost Souls src/skeria socket path, framing, parsing, follow, serving, activities, notices and suggestions with their tests. Keep command authority explicit. | Preserve existing replay positions, catch-up, cancellation and separate socket identities. The sample view-socket.ts uses a type assertion and assumes trusted input. Replace it with runtime validation, bounded writes and correlated replies before treating it as reusable transport. |
| Core views | Offer optional snapshot acceptance, refresh correlation, backoff and deadline helpers with injectable clocks. | Do not hard-code the first advertising publisher, example topic names, counter shape or refresh periods. Validate application data before advancing a view's revision. |
| Core terminal | Keep screen, row fitting, loading, keyboard handling and rendering behind an optional entry point. | The current pane runner imports Follow updates and already has a settle delay and a maximum wait. Preserve behavior first. Generalize the update source separately and avoid stacking two redraw schedulers. Headless imports must work without a terminal. |
| Game observer | Own parsing, map certainty, routes, decisions, persisted corrections and the authoritative shared snapshot. | Use a single writer. Group related location, certainty and movement fields in a single revision when readers require consistency. Independent topics do not provide a transaction. Publish replaceable state only. Keep replay passive. |
| Display and automation clients | Select a publisher, validate each payload, refresh after reconnect and present freshness. | A grid invalidation can lead to a directed fetch at the consumer's dimensions. A stale or missing snapshot cannot authorize a command. Keep one outstanding request per view and retire old view IDs. |

The next extraction should first move code without changing behavior. Pin the packed ESM package and declarations, prove a clean consumer works, then introduce the optional view helpers. Compare a passive observer against deterministic recordings before switching the sole owner of effects. Include a deliberately changed fixture to prove the comparison reports its first divergence. After cutover, closing a display must leave a running walk alone. Losing the observer must end automatic input and return control.

### Remaining Phase 3 decisions

3F should close the race between status and acquire. Lost Souls src/skeria/control.ts and the drive example currently observe a holder and later ask for takeover. A successful regression suite cannot make that pair atomic. The kernel already assigns grant numbers that are never reused within a session. Checking only the participant number permits the same socket to release and reacquire in between. Prefer binding automatic borrowing to the caller's grant at invocation if continuity is required. The current roster exposes a controlling flag, and the provider receives the caller number. A grant-at-call guarantee needs additional kernel evidence. Review how to convey it, how to handle vacancy and cancellation, and how legacy automation declines before implementing. Manual takeover remains explicit.

3G should freeze the resulting contract, repeat the matrix after 3F, exercise cancellation and rejoin with the packaged TUI and capture final revisions in the coordinated manifest. Keep the existing baseline. This checkpoint does not authorize a merge or a game-client cutover.
