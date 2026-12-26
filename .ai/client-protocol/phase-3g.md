# Phase 3G — Contract review and extraction boundary

Draft for review, 25 December 2026. Skeria d22eeda includes delivery through c286472, the compatibility driver at 28a2e90, conditional acquisition at cd4da3d and mixed TUI coverage at d22eeda. See Atelier docs/SkeriaCheckpointB.json for the paired builds. The [wire contract](../../docs/client-protocol.md) governs clients.

## Delta from the [inventory](inventory.md)

Compared the distinct Request op literals and ErrorCode union in src/service/messages.ts with the contract. All 30 operations and 29 errors appear there. No new request name, journal kind or protocol version. Two additional errors, not-ready and grant-changed. The five groups still describe responsibilities without introducing dispatch layers.

| Group | Change from A | Client obligation |
| --- | --- | --- |
| Session | The greeting advertises limits and support. The request ceiling remains 65536 bytes before LF. | Recheck every socket. Older parsers can ignore unknown fields. Never test a feature by attempting a consequential operation. |
| Journal | subscribe can opt into disposable messages on the live session. Filters apply after catch-up. | Refresh after joining. Never derive a replay cursor from disposable traffic. |
| Messaging | message accepts ephemeral true with topic and JSON data for a participant or broadcast. queued reports admission. Broadcast adds accepted and skipped counts. | Require directedEphemeral and, for broadcast, ephemeralBroadcast. Stay within 32768 serialized data bytes. A missing frame must never change decisions or require replay. |
| Invocation | A live provider sees callerGrant only for a controlling caller. | Bind it to that call and socket. Observe cancellation separately and release a late acquisition before sending anything. |
| Authority | acquire with takeover true and expectedGrant checks continuity atomically. | Require advertised support. Stop on grant-changed or missing evidence. Keep explicit manual takeover available. |

Routing already shares topic matching, live eligibility and write admission. Each encoded recipient copy counts through completion against 131072 bytes and 256 disposable writes per recipient and 2097152 bytes globally. Keep cleanup tied to the write. Directed failures identify an unavailable or saturated target. Broadcast skips saturated readers and continues. Combining those replies would obscure recovery. Preserve separate durable ordering, editor queues and invocation cancellation. No managed stream, generic RPC or further routing abstraction is justified by the fixtures.

## Evidence and limits

The [mixed driver](../../test/view-compatibility.ts) uses independent build stamps. Each CLI reads the same fixture journal as its peer. The opposite TUI loses its socket during a pending command. Check cancellation at the provider, a new controlling participant in the original session, one copy of each screen marker, one command lifecycle, one input and no persisted callerGrant. This complements the [conditional acquisition tests](phase-3f.md) and [stall and recovery experiments](phase-3e.md). Use the [broadcast measurements](phase-3d.md) as historical performance evidence. Timing is workload dependent.

## Recommended next review

1. Extract the existing transport and optional terminal code with their tests unchanged. Preserve separate connection identities. Test a packed ESM build with declarations in a clean Node 26 consumer and a headless import without a terminal.
2. In a separate change, replace the Lost Souls status-then-takeover sequence with negotiated conditional acquisition. Retain tests for intervening grants, cancellation and unsupported kernels. This race remains in the pinned consumer.
3. Validate wire data at runtime before offering optional view helpers. Keep publisher selection, application schemas, dimensions and revision rules outside the kernel. Try broadcast invalidation and independent directed fetches before introducing server-side view state.
4. Require passive transcript comparison before transferring effects. Include a deliberate divergence and verify the first mismatching step is reported. Test that losing a display leaves navigation running and losing the observer stops automatic input. The protocol fixtures cannot establish game parity.
