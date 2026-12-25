# Client protocol review

Phase 2 • 25 December 2026 • refactor/client-protocol

Scope agreed in Atelier afb8fa7, docs/SkeriaWireProtocol.md and docs/SkeriaCompatibility.md. Baseline 97d995b. Keep the existing v1 wire behavior and packaged clients unchanged.

1. Inventory all request names against the Request union and parser. Map their guarantees, error cases and lifetimes to tests. Flag mismatches between docs and behavior.
2. Add characterization tests at the service boundary for unnegotiated extensions, replay and authority races. Use synthetic clients only. Separate characterization of legacy behavior from requirements for future peers.
3. Reproduce checkpoint A in clean temporary copies, run the candidate checks and exercise the same external fixture suite with the new build. Compare results. Review the inventory, tests, proposed exchanges and unresolved choices before committing or starting phase 2½ or 3.

Keep small bisectable commits on work branches through coordinated final review. No protocol extensions, launch changes or production refactors in this phase. Design sketches remain drafts.

## Findings for review

The [inventory](inventory.md) assigns each of 30 operations one primary group and links its existing tests. Keep the five groups as documentation and library boundaries. The kernel owns ordering, participant identity, deadlines and authority. Applications own domain state and whether fresh data supersedes old data.

Retain separate names for exact and paged reads, calls and activities, drafts and suggestions. Share validation and test fixtures first. A call has one caller, while an activity may continue after the call ends. Hidden input requires active kernel handling. A single generic message operation cannot preserve these distinctions without additional rules.

### Current exchanges to preserve

Read arrows in each example as logical dependencies. Different sockets and journal delivery can interleave.

- **Unknown fields.** A text message with an unknown delivery hint returns posted(seq). A directed recipient subscribing after the fact receives the numbered message in catch-up. A data-only payload lacking required text fails with bad-request. The new delivery test uses a deliberately unknown field so future supported options can coexist with it.
- **Changing controller.** Client A holds the grant. B sees A in status. C takes control. B's ordinary acquire fails with control-held. An unconditional takeover by B with an unknown guard still revokes C. The new three-party case reproduces that risk with no game commands.
- **Call and stop.** Caller gets called. Provider handles one live call, starts an activity linked to it and replies. The caller can still stop the activity. Only the live activity-stop asks the owner to act. When the provider subscribes from zero, both records arrive as replay events. The new test checks no second notification, journal write or upstream input.
- **Hidden input.** An editor publishes a visible draft. ECHO turns on and watchers receive a clear. A new visible draft and a suggestion both fail with input-hidden. Never route around that restriction with a generic channel. See service test 432.
- **Late completion.** Ask twice before the first answer. The older request receives an empty result, its late offer fails with unknown-completion and the newer request can finish. After 300 ms or provider departure the outstanding request also resolves empty. See 2578.
- **Provider departure.** An open caller receives call-ended(provider-left). A running activity owned by the departing participant ends with client-left. A replacement using the same label gets neither operation. See 2499 and 2742 for the individual lifetimes. Add a combined reconnect case before changing ownership logic.

## Draft decisions for phase 3

See the [Phase 3 sub-plan](phase-3.md) for the proposed increments, affected files, tests and review gates.

These are example exchanges for review, not implemented wire fields. Settle them before modifying the parser. Keep phase 2½ independent.

1. **Discovery and opt-in.** New kernel → old client sends the existing hello fields plus optional capabilities. The client can ignore additions. Old kernel → new client omits capabilities. Disable conditional borrowing and ephemeral publishing on that connection, even if the CLI on disk is new. Do not retry a refused feature with weaker semantics. A new receiver should explicitly opt in to live data on a running subscription, reuse address and topic filters, and never see it during replay or after unsubscribe. Test all four old/new pairings. Reject ambiguous text plus data, unknown recipients and conflicting reply references explicitly.
2. **Transient messages.** Illustrative request `{"v":1,"id":"f1","op":"message","to":3,"topic":"view","ephemeral":true,"data":{"revision":7}}`. A proposed answer `{"v":1,"id":"f1","type":"queued"}` has no seq. A live recipient gets the kernel-supplied origin and payload in a distinct notification. Queue acceptance cannot prove receipt. A durable event at N followed by this exchange and a second durable event must replay as N and N+1 with no artificial gap. No target, replyTo or causedBy can reference the transient delivery. Keep durable text unchanged by default. Decide separately whether recorded structured payloads have a demonstrated use.
3. **Recovery.** Prefer complete replacements over deltas for disposable state. On a suspected loss, re-read the current state. An idle reader missing the last update cannot infer that loss from revision gaps. Trial bounded leases or periodic revalidation in the client library. Renew or mark stale, re-read after reconnect and reject old publisher IDs. Test loss of the initial request, the last frame and a late reply after a newer resize. Do not let an ephemeral channel carry the sole evidence for an action.
4. **Limits and overload.** Keep the current 64 KiB request limit until representative serialized measurements justify a change. Compare that baseline with trial ceilings of 256 KiB of data in a 512 KiB frame, including multibyte text, escaping, exact boundary and one byte over. Budget pending encoded bytes per peer and across the session. A count of 256 notices alone could allow 64 MiB of 256 KiB payloads per reader. Measure peak memory, queue depth, drops and control latency under bursts with a stalled reader. Favor explicit backlog on a full directed queue. Decide partial broadcast semantics, ordering relative to live, cancellation and a resync signal before adoption. Do not coalesce arbitrary messages by topic because two independent views may share it.
5. **Conditional takeover.** Illustrative acquire fields `{"takeover":true,"expectedController":1}`. Check and change in one kernel decision. If C has replaced A or control is vacant, propose returning control-held or a dedicated mismatch error without altering the grant. Test unchanged, replaced, released and reacquired by the same participant. Decide whether checking the current participant suffices or the exact originating grant must match. Keep deliberate unconditional takeover available to the player. A call never confers command authority.

## Verification on 25 December 2026

Checkpoint A reproduced using fresh local clones of 97d995b and the pinned external consumer 2a2759e, reusing installed dependencies. Node 26.15.1 and txiki.js 26.11.0. Ran npm run check in the kernel, then npm run check in the consumer with LOSTSOULS_TEST_SKE pointing to that build. Repeated with the Phase 2 kernel checkout and the same consumer. Both binaries report 97d995b because production sources are unchanged. All four consumer feature probes matched both.

| Run | Runtime files passed | Packaged tests passed | Consumer tests passed |
| --- | ---: | ---: | ---: |
| A | 36 | 124 | 447 |
| Phase 2 | 37 | 124 | 447 |

No failures or skips. Rechecked formatting after editing the reference. Checked all 30 request names against the inventory and all 27 error codes against the summary. These are fixture results only. No private session replay or live game access.

## Review boundary

Review the tests and documentation as two potential commits, then confirm phase 2½ separately. No production wire fields or defaults changed. Dependencies, historical recordings and live sessions are outside this increment.
