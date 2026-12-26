# Phase 3F — Expected grant experiment

Draft for review on refactor/client-protocol above c286472. [Wire contract](../../docs/client-protocol.md#conditional-takeover) and [example](../../examples/drive-client.ts).

## Decision under test

Use one grant number as the comparison value. It already distinguishes successive holders, including two periods of control by the same socket. Client numbers still identify who called. A grant is session-scoped and must never be carried to a new connection. It is neither a secret nor a permission token. Trusted clients can still make explicit manual takeovers.

The service captures the caller's grant at invocation before dispatching the live call. No field is copied from a caller-supplied argument or replayed journal event. A non-controlling caller supplies no grant. A provider requires explicit expectedGrant support and a valid callerGrant before attempting the conditional transfer. It never substitutes the latest observed holder or automatically retries a failed transfer.

Compare inside Control.acquire before the existing-holder shortcut, queue invalidation, incrementing the grant counter, recording a change, revoking or notifying the window. A successful match uses the normal transfer path. Vacancy or mismatch returns grant-changed. An already disconnected game retains not-connected. A stale request by the current holder also fails, while a matching duplicate by the current holder returns its own grant. An unnumbered client gains no participant number for a refused conditional attempt.

## What this protects

- A invokes while holding grant 10. If C intervenes, B cannot displace C with 10. If A releases and reacquires, B cannot displace A's newer grant either. A check of the client number alone would miss the latter.
- Releasing without replacement also invalidates the expectation. Starting automation with no controller requires a new decision.
- There is no status round trip and no new reservation, timer, operation or durable record. Calls and ordinary manual acquisition otherwise keep their existing behavior.
- A caller can cancel without giving up control. A pending conditional transfer may still succeed. The example correlates acquisition, activity and reply acknowledgements, releases a late grant and waits for call-updated before its first send. Cancellation may therefore cause a temporary handoff even though no command runs. Preventing the handoff itself would need an additional open-call precondition.
- Older kernels can ignore unknown fields on unconditional takeover. Require hello.capabilities.expectedGrant to equal true on the actual socket. A raw request with takeover true sent without this check remains dangerous on a legacy peer.

## Evidence and migration

The [service tests](../../test/txiki/test-service.ts) cover matching grants, mismatched grants, vacancy, intervening control, same-client reacquisition, a borrower already in control, provider departure, malformed requests and queued writes. The [walker fixtures](../../test/drive-grant.test.ts) exercise missing support, absent grants, refusal, cancellation and late acknowledgements. The existing packaged TUI test covers normal return, manual interruption, suspension and provider death. The actual baseline binary at 97d995b refused the updated example without changes to the roster or journal position.

Lost Souls still uses the existing two-request check. During core adoption propagate callerGrant from the live notification through the served command context and require negotiated support in the borrowing helper. Do not treat the current compatibility run as adoption of this safeguard. Repeat cross-version checks after pinning the branch for 3G.

Checks on the uncommitted candidate c286472-dirty passed 37 runtime files and 153 packaged tests. Lost Souls 2a2759e passed 447 tests against the rebuilt binary via LOSTSOULS_TEST_SKE. No skips. The initial concurrent run hit the existing virtual list wrapping test's 20-second deadline. Skeria passed on its own with unchanged deadlines and assertions. No production Lost Souls files changed.
