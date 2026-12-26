# Phase 3 workplan for the client protocol

**Draft for review, 25 December 2026.** Skeria branch `refactor/client-protocol`. Based on the [Phase 2 findings](workplan.md), [operation inventory](inventory.md), [v1 contract](../../docs/client-protocol.md) and Atelier's design at `afb8fa7`. Phase 2 tests are at `8e2668c` and documentation at `a17eb6d`. The workspace preview is 2bbb135. The Phase 3 plan at 13ddbfc precedes the first implementation.

## Outcome and boundaries

A client connecting to a running kernel can discover what it supports, exchange replaceable structured views without adding journal positions, and borrow control only from the intended participant. Existing players, subscriptions, recorded messages and saved sessions keep their v1 behavior. No in-place kernel upgrade is required.

The five groups describe responsibilities. Session advertises support. Journal retains ordered evidence. Messaging carries disposable updates. Invocation identifies the caller and the lifetime of work. Authority decides whether control can change. Keep their guarantees distinct even when they share parsing or routing code.

Keep JSON lines and v1 unless the compatibility tests show a breaking change. Keep the record version and journal schema unchanged. No general stream registry, persistent shared store, game schemas, layout, launcher, new dependency or client library extraction in this phase. No commands or decisions that depend on every ephemeral update reaching its destination.

## Sequence and review policy

| Increment | Deliverable | Depends on |
| --- | --- | --- |
| 3A | Capability discovery and legacy fixtures | Approved starting checkpoint |
| 3B | Size and latency measurements, proposed limits | 3A baseline |
| 3C | Opt-in directed ephemeral messages with bounded delivery | 3A and reviewed 3B limits |
| 3D | Topic fan-out and overload policy | 3C |
| 3E | Recovery example and end-to-end delivery tests | 3C, plus 3D if broadcasts are adopted |
| 3F | Atomic conditional acquisition and lending example | 3A, independent of 3B–3E |
| 3G | Compatibility checkpoint and final contract review | All adopted increments |

Work in this order unless changed at review. Each increment ends with a diff, evidence and a decision to proceed, revise or stop. Confirm before implementation of the next increment and before commits or pushes. Keep changes independently bisectable. Where useful, separate passing characterization tests, behavior with its tests, and example migrations. Document each supported field in docs/client-protocol.md when it ships on the branch. Never advertise an incomplete feature. Roll back a dependent example before its capability. Keep all changes on work branches through the eventual coordinated merge.

## 3A — Discover capabilities on the actual socket

**Objective.** Let a new client recognize an older peer before asking it to enforce new behavior. No new commands, delivery or authority semantics in this increment.

- In `src/service/messages.ts` define an optional, typed capabilities object on hello. In `src/service/client.ts` emit the existing session, name and latest fields plus supported features and the current request limit. Use the existing maximumRequestBytes constant. Do not allocate a participant number or write a journal event. Do not advertise transient delivery or conditional acquisition yet.
- Proposed initial fragment is `"capabilities":{"maximumRequestBytes":65536}`. Prefer explicit feature entries with their own limits when enabled. Missing, malformed or unknown support must never enable an optional action. Keep `hello` distinct from roster hints and command offers. Do not infer support from a version string, installed binary or successful response to a trial request.
- Audit `src/cli/kernel-client.ts`, `src/cli/reconnect.ts`, the bridge and examples for assumptions about the greeting. Preserve unneeded fields unchanged and avoid new global state. Re-evaluate capabilities on every connection. A newly installed CLI may rejoin an older running session.
- In `test/txiki/test-service.ts` update the exact greeting expectation. Assert the original fields and absence of a client number. Use a fixture with an old greeting and a future unknown capability in `test/ipc-examples.test.ts` or a dedicated compatibility test. Retain the old peer independently of the new types. Check that existing consumers accept the additive greeting and old sessions still replay.

**Exit.** Review the field vocabulary, units, source of limits and compatibility evidence. The only visible change is the additive greeting. Neither a probe message nor a takeover is needed to detect support.

## 3B — Measure before increasing packet limits

[Measurements and proposed limits for review](phase-3b.md)

**Objective.** Choose a frame limit and a memory budget using representative structured data. Commit measurements and a repeatable method separately from runtime changes.

- Extend the opt-in measurement tooling beside `test/measure.ts`. Use synthetic sparse and dense grids at 40 × 40, 50 × 50 and a larger stress size. Compare verbose objects with compact palettes and row data. Include multibyte text, escaped strings and metadata. Measure serialized payload, complete request and outgoing notification separately. Keep all fixtures game-agnostic.
- Establish the existing 64 KiB framing baseline in `src/split-lines.ts` and its service caller. The current line limit excludes the LF. Test fragmented input, multiple requests per read, exact fit and one byte over. Keep a distinction between framing rejection, which may close the socket, and a parseable oversized payload, which should give a request error.
- Compare the current ceiling with trial limits of 256 KiB serialized data and 512 KiB total request. Measure full payload costs offline if a frame cannot pass today's reader. Estimate the upper bound across 32 sockets, including partially read frames and encoded output awaiting write. The existing count cap of 256 notices does not bound bytes adequately for large payloads.
- Record throughput, bytes per update, queue peaks, memory and control response latency with zero, one and multiple readers, including a stalled peer. Use current traffic as a control. Repeat the same workload after 3C and 3D. Keep platform-dependent timings out of deterministic pass/fail tests.

**Exit.** Review a table of measured sizes and baseline latency. Agree on the smallest justified frame and payload ceilings, per-peer and aggregate queue budgets and an acceptable latency regression before implementing delivery. If 64 KiB suffices, leave it alone. Any framing increase must preserve old operation-specific limits and reject newly oversized ordinary requests.

## 3C — Deliver one disposable update to one opted-in recipient

[Implementation and measurement review](phase-3c.md)

**Objective.** Add a complete, safe directed path including bounds, error handling and cleanup. Do not expose a partially implemented mode.

Suggested v1 exchange, abbreviated to one subscription and one post on different sockets. The example assumes the recipient has been assigned number 3 and the sender number 7.

```jsonl
{"v":1,"id":"watch","op":"subscribe","kinds":["message"],"topics":["view"],"ephemeral":true}
{"v":1,"id":"f1","op":"message","to":3,"topic":"view.grid","ephemeral":true,"data":{"revision":7}}
{"v":1,"id":"f1","type":"queued"}
{"v":1,"type":"ephemeral","client":{"number":7},"to":3,"topic":"view.grid","data":{"revision":7}}
```

The receiver must first reach live. The acknowledgement and delivery have no ordering guarantee across sockets. Queued means accepted for delivery. It gives no assurance of receipt or retention.

- Extend request and response types, runtime validators, error codes and capability data in `src/service/messages.ts`. Reuse topic validation and JSON size accounting. Preserve default recorded text messages and their posted(seq) replies. Propose data-only ephemeral payloads with no text, replyTo or journal references. Reject ambiguous combinations and unsupported flags. Test null, false, zero, empty structures and missing data separately. Decide whether to reserve structured durable messages for a later need.
- In `src/service/client.ts` and `src/service/server.ts` reuse participant identity, address lookup and topic-prefix matching. Validate a running subscription, opt-in, kind and matching prefix. Reject saved-session opt-in. Distinguish an absent recipient, one not ready or not subscribed, and a full queue. Decide exact error names before coding. Prevent delivery before live, after unsubscribe acknowledgement or to a replacement socket. No implicit opt-in by existing TUI, history or bridge clients.
- Account for pending encoded bytes before enqueueing. Reserve space per recipient and across the service. Include in-flight writes until completion. Return backlog on directed saturation. Release accounting on write, failure, cancellation and close. Bound work per turn and never await a slow recipient in the sender's path. Preserve existing reliable notifications and the ability to revoke control. Do not route transient traffic through recordMessage, journal append or history.
- Extend service tests with two recipients, topic boundaries, mixed traffic, repeated unsubscribe and resubscribe, saved sessions and slow writers. Between durable events N and N+1 exchange multiple frames. Assert unchanged journal positions, no replay, no invented gaps, no history or exact lookup for the frames and no output to the upstream peer. Test actual disk-backed replay through the packaged kernel as well as the in-memory harness.

**Exit.** Demonstrate the directed use case with a legacy watcher present. Prove queue bounds and cleanup under failure. Publish the capability only with working validation, delivery, documentation and tests.

## 3D — Decide whether transient broadcast earns its cost

[Broadcast policy and measurements](phase-3d.md)

**Objective.** Allow one producer to publish shared values to interested peers where this simplifies clients. Retain directed delivery for individual views.

- Compare producer-side directed fan-out against `to:"broadcast"`. If demand is weak, defer broadcast explicitly and keep the directed contract complete. Otherwise add a discoverable broadcast capability and reuse 3C subscriptions and sender exclusion.
- Proposed policy is best-effort delivery to ready matching peers. A saturated watcher must not stall others. Decide whether to return counts for accepted and skipped deliveries and how to represent zero recipients. A sender must never retry the entire broadcast as if no one received it. Preserve the existing semantics of recorded broadcast.
- Share immutable encoded data where beneficial. Keep accounting conservative and test the aggregate budget. Do not collapse updates by topic alone. Two independent views on one topic may have different recipients, dimensions and revisions.
- In service and packaged tests mix filtered, unsubscribed, slow, legacy and healthy readers. Exercise fan-out during catch-up, departure and shutdown. Re-run 3B measurements and confirm the chosen fairness and memory bounds.

**Exit.** Review the need for broadcast, loss reporting, measured costs and whether the same outcome is simpler with directed requests. Record any deferral so no client comes to depend on it.

## 3E — Demonstrate resynchronization without a kernel view registry

**Objective.** Prove a client can obtain a consistent current view after a late join, missed update or publisher restart.

- Add a small synthetic producer and reader under `examples/`, document their use in `docs/usage.md` and drive them from `test/ipc-examples.test.ts`. Use only the public socket. Treat this as evidence for the later library, not an implementation of game logic.
- Use existing topic hints and status for discovery. Bind requests to the selected publisher. Include application request ID, publisher instance, view ID and revision in the payload. A kernel request ID only matches its own acknowledgement. After reconnect discard stale bindings, repeat discovery and fetch a full snapshot.
- Compare stateless reads after invalidation against publisher-managed registrations with expiry. Drive two independent consumers requesting 40 × 40 and 50 × 50 views. Resize one, delay its older reply, detach it and verify the other remains coherent. Check no unnecessary view work with zero readers.
- Simulate loss of the initial request and the last update before a quiet interval. Use a controlled clock to test bounded revalidation or lease expiry. A full snapshot must repair state without requiring an unbroken revision sequence. Drop old replies, clear invalid views and expose stale state. No retry of game commands or control actions.

**Exit.** Select the simpler proven client pattern, document ownership and recovery, and capture the expected consumer behavior for phases 4–5. The kernel remains unaware of application view IDs and revisions.

### Revised 3E increments

[Snapshot conventions and review evidence](phase-3e.md)

1. Define independent full snapshots with publisher instance, view, request and monotonic revision. Test duplicates, gaps, empty values and obsolete replies.
2. Discover publishers and refresh periodically with bounded retry, including idle and restarted publishers.
3. Compare stateless invalidation and directed fetch with registrations for independent 40 and 50 cell views, including resizing and detachment.
4. Coalesce rendering, track freshness and simulate missed final updates with controlled clocks. Supplement with a real debugger-style integration test. As an early transport check, stop only a disposable Node reader with SIGSTOP, confirm it stopped, saturate its queue with directed and broadcast traffic, verify directed backlog and broadcast skips while a healthy reader advances, then SIGCONT. Verify that a consumer refresh restores the last skipped revision without another broadcast. Bound the test and clean up even on failure. Never signal a user process. Reuse the example reader here once available.
5. Document runnable examples, evidence and compatibility. Keep all application semantics outside the kernel.

See the [3E.5 compatibility checkpoint and extraction review](phase-3e.md#3e5--compatibility-checkpoint-and-extraction-review).

### Early 3E.4 evidence — real process suspension

Run `npm run build && node --test test/suspended-view.test.ts` with Node 26 on macOS. The [test](../../test/suspended-view.test.ts) starts a private local fixture and a [dummy receiver](../../test/stoppable-reader.ts) and checks the child state with ps. Each case fills the same recipient queue using one delivery mode. The test waits for eight consecutive capacity refusals, verifies a directed backlog and a partially accepted broadcast, then resumes the child on its original socket.

With 16000 bytes of padding, sample runs accepted eight writes before saturation. The healthy reader received revision 18. The resumed reader reported revision 8 in a directed refresh request after 250 ms of silence. A full-sized response brought it to 18 with no later broadcast. Queue depth depends on socket buffering and scheduling. Assert the observed loss and convergence instead of a particular revision number. This only proves the fixture recovery path. Periodic revalidation, lost refresh handling, publisher replacement and rendering tests remain in the increments above.

## 3F — Make borrowing conditional at the point of transfer

[Expected grant experiment and review](phase-3f.md)

**Objective.** Prevent automation from displacing an intervening controller while preserving explicit unconditional player takeover.

- Test the agreed exact-grant alternative. Capture callerGrant only on the live call notification when the caller holds control. Require hello.capabilities.expectedGrant before sending acquire with takeover true and positive expectedGrant. Compare synchronously before the same-holder shortcut. Refuse a different or absent grant with grant-changed. No grant reuse across sockets or sessions by the borrower. Keep manual takeover and the journal unchanged. A successful comparison establishes continuity only, not that the call remains active. Test cancellation separately.
- Review `src/service/client.ts` and `src/session/control.ts`. Perform the check and transfer synchronously in one authoritative operation, before marking any grant taken, incrementing counters, recording events or notifying peers. A mismatch or vacancy should leave grants, pending sends, journal and window unchanged. Prefer a distinct mismatch error if clients need to distinguish it from control-held. Resolve the already-holder case explicitly. Leave ordinary acquire, release and manual takeover intact.
- Update `examples/drive-client.ts` to use the negotiated condition for a live caller, replacing the separate status check as authorization. Without support, fail automatic borrowing clearly. Never retry with unconditional takeover. Preserve the activity-before-reply and release-before-end sequence. Handle cancellation during acquisition and promptly release a late grant without sending.
- Test A holds control, B asks to borrow and C intervenes. Include matching, vacant, expired, same-participant reacquisition, wrong grant, provider loss, cancellation, revocation and a queued send. Assert the identity and exact grant of the survivor, absence of spurious control events and no upstream bytes on refusal. Keep the Phase 2 unknown-field case as a legacy warning. Exercise the example with the packaged TUI and an older greeting.

**Exit.** Review the exact guard and errors, visible fallback and race tests. Old clients retain their existing behavior and inherent race until they adopt the new guard. The new guarantee applies only to a negotiated conditional request.

## 3G — Freeze the compatibility evidence

[Contract review and extraction boundary](phase-3g.md)

**Objective.** Hand a tested, documented protocol to the client library without merging any main branch.

- Run Node 26 and txiki.js checks at every implementation boundary. Run `npm run check` in Skeria and the pinned external consumer with `LOSTSOULS_TEST_SKE` selecting the candidate artifact. Verify expected feature paths actually ran. Use isolated fixture sockets and homes. No live sessions or private replay without separate approval.
- Build checkpoint A and the candidate in separate checkouts. Cross both kernel revisions with both generations of example clients and CLI. Verify joining an older running kernel from a newer CLI, not just launching a matched binary. Verify old durable recordings still replay identically. New clients must visibly decline unsupported behavior without sending a probe. Neither negotiation nor reconnect may redirect an outstanding invocation.
- Compare journal sequences, ordering, upstream bytes, terminal output, resource limits and latency against baseline. Keep deterministic assertions separate from measured performance. Record the exact commands, toolchain, pinned peer revisions, fixtures, counts, skipped paths and accepted differences for the next Atelier manifest.
- Reconcile the request inventory, error table, examples and feature limits with the final code. Review opportunities to share routing, topic validation and cleanup. Defer removal of existing operations, generic transient RPC and input collaboration changes unless a separate case is approved.

**Exit.** Review the cross-version results and all unresolved discrepancies with the user before phase 4. Preserve intermediate commits for bisection. No pushes or promotion to main as part of Phase 3.
