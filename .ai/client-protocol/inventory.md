# Protocol inventory at 97d995b

For changes after this baseline, see the [Phase 3G contract review](phase-3g.md). The rows and open issues below describe checkpoint A.

Phase 2, 25 December 2026. Read alongside [the wire contract](../../docs/client-protocol.md). The five groups are a reading aid. They introduce no routing layers. Source checked in src/service/{messages,client,server,calls,activities,completions,commands}.ts and src/session/{session,control,journal}.ts.

Each row gives the important request fields, answer, live consequences, journal kind if any, limits and failure or cleanup rule. Numbers in the last column are starting lines of tests in test/txiki/test-service.ts at the pinned revision. They identify evidence for behavior, not exhaustive branch coverage. The new test-request-inventory.ts supplies a parseable v1 example per Request op and checks an unknown envelope field. Adding a request breaks its exhaustive type check until someone adds an example.

## Shared rules

- One UTF-8 JSON object per line, v1, request id up to 128 characters, request up to 64 KiB. The kernel sends hello first. A malformed request can return error without id. A framing overrun can close the socket. Test 748, 798, 813. At most 32 connected peers (1817). A pending live notice count of 256 closes a stalled peer on the next notice. This is a count, not a byte budget.
- Request IDs correlate replies only. A client number identifies one participating socket. A session and sequence identify durable evidence. A grant belongs to one controller. Reconnection resets connection state. See 569, 1750, 1769, 2000. Unnamed participants need not have a departure event.
- No grant is required unless stated. A recorded kind below is replayable evidence subject to gaps. Never run an operation on replay. Live notifications and acknowledgements have no independent replay position. Where an operation has no recorded kind, look for the next live snapshot on reattachment or ask again if safe.
- Every row is subject to malformed arguments (bad-request) and unsupported-version. Subscription and storage errors can end a read. Any socket loss ends delivery on that connection. Rejoin by session ID, never by display name alone.

## Session

| Request | Reply and effect | Limits and lifecycle | Evidence |
| --- | --- | --- | --- |
| status | status with roster, controller flags, connection, window and history positions. No event | Point in time only. A reader uses no participant number | 699, 1769, new takeover case |
| identify name | identified with number. client event on first name, rename and named departure | 1–64 code points. Same name on same socket is idempotent. Names can collide | 197, 569, 646 |
| sessions | sessions listing saved sessions. No event | Read only, storage-failed on read error | 699, 1769 |
| advertise-topics topics | topics-advertised. Updates status hints only | Replace at most 32 total prefixes, clear with empty object or leave. No exclusive names | 1039 |

## Journal

| Request | Reply and effect | Limits and lifecycle | Evidence |
| --- | --- | --- | --- |
| subscribe after/last/session, kinds, topics and live options | subscribed, replayed event or gap, then live for current or end for saved. Live tail and recording updates, optional draft, command and activity state | One per socket. after and last exclude each other. 1–32 topic prefixes. already-subscribed, unknown-session, bad-position. A slow reader can catch up or see gaps | 748, 822, 849, 863, 916, 947, 1405, 1573, 1612 |
| unsubscribe | unsubscribed ends delivery. No journal entry | not-subscribed if absent. Clears subscription-specific editor state. Independent offers and grants belong to the connection | 432, 748, 1528, 1556 |
| history before, limit, filters | history items and nextBefore. Running session, explicit read includes directed messages | 1–500 items, 2,000 positions, 256 KiB target with single-item exception. One pending history or exact read, history-busy | 947, 1188–1359 |
| get-event seq | event-result with one item or clipped gap. Running session, same visibility as history | Same pending read slot. Future position gives bad-position | 1109, 1153 |
| annotate target, topic, data | annotated seq. New annotation event leaves target intact | Current-session event required. 8 KiB serialized JSON. Missing or gap gives unknown-target | 379, 916, 947 |

## Messaging

| Request | Reply and effect | Limits and lifecycle | Evidence |
| --- | --- | --- | --- |
| message to, topic, text, replyTo? | posted seq. Recorded message. Live and catch-up honor recipient, broadcast excludes sender | Topic 1–64 and text 1–4096 code points. unknown-client or bad-position. Posting does not imply receipt | 227, 267, 947, new delivery case |
| input-draft revision, text, appliedSuggestion? | draft-shared. Watchers get input-draft after live. No event | Edit subscription, increasing revisions, 4094 bytes. Coalesce, withdraw on null, ECHO or departure. stale-draft, input-hidden, not-an-editor | 432 |
| suggest-input to, text, baseRevision? | suggestion-forwarded token, input-suggestion to editor. No event or automatic acceptance | 4094 bytes. unknown-client, not-an-editor, input-hidden or backlog at 16 pending. Token can appear in later draft | 432. Queue saturation needs a dedicated case |

## Invocation

| Request | Reply and effect | Limits and lifecycle | Evidence |
| --- | --- | --- | --- |
| offer-commands commands | commands-offered. Live commands snapshot to watchers, names in status. No event | Replace 32 offers within 16 KiB, at most 16 parameters each. Withdraw on leave or empty list | 2206, 2338 |
| call to, command, arguments?, timeoutMs? | called with call event seq. Provider gets live call. Caller receives call-ended, also recorded | 16 open per caller, 8 KiB arguments. Quick 30 s, task unlimited by default, explicit timeout up to 10 min. unknown-client, unknown-command, too-many-calls. Provider validates arguments. Never reassign | 2276, 2395, 2473, 2499 |
| reply call, outcome, text, data? | call-updated. Terminal call-ended to caller and journal | Provider only, 8 KiB combined. Exactly once, unknown-call after close | 2276, 2395 |
| cancel call | call-updated. call-ended recorded and delivered. Provider gets call-stopped | Caller only, unknown-call otherwise. Timeout and caller loss also stop pending work. Provider departure ends call | 2395, 2499 |
| progress call, text | call-updated. Live call-progress only | Provider only, 8 KiB, unknown-call. Latest pending value replaces older ones, cleared at end | 2276, 2395, 2553 |
| complete to, command, parameter, text | Live complete to provider, completions to caller. No event | One pending per caller. 200 characters. Empty on supersession, timeout at 300 ms or provider loss. Validate offer and parameter | 2578 |
| offer-completions completion, items | completions-offered to provider, completions to caller. No event | Correct provider only, up to 20 items. Late answer gets unknown-completion | 2578 |
| start-activity type, status, causedBy? | activity-started with activity event seq. Initial activities snapshot for late watchers | Four per owner, 4 KiB status. too-many-activities or bad-position. Independent of caller lifetime | 2685, 2828, 2875 |
| update-activity activity, status | activity-updated reply and recorded event. Full replacement | Owner only, unknown-activity or too-many-updates beyond 10/s | 2685, 2742, 2875 |
| end-activity activity, outcome, summary?, reason? | activity-updated reply, activity-ended event | Owner only. Ends once. Departure produces client-left. Further changes give unknown-activity | 2685, 2742 |
| stop-activity activity, reason? | activity-updated reply. First request records activity-stop and notifies owner | Anyone. Repeated requests while open do not repeat delivery. Owner decides when to end. unknown-activity after end | 2778, new provider replay case |

## Authority

| Request | Reply and effect | Limits and lifecycle | Evidence |
| --- | --- | --- | --- |
| acquire takeover? | acquired grant, generation and number. Control change recorded as control. Prior owner gets revoked on takeover | One controller. control-held without takeover, not-connected without game. No atomic holder check | 1900, 1940, 2000, new takeover case |
| release grant | released. Records control release | Holder and current grant required, else not-in-control. Departure also ends control | 1900, 2000 |
| send grant, text, causedBy? | accepted seq then settled. input event before write, input-failed on discarded or uncertain | Current grant, 4 KiB encoded including ending, 32 KiB queue. not-in-control, backlog, bad-position, not-connected. No retry after uncertainty | 1864–2073 |
| gmcp grant, package, data? | accepted then settled. Sent gmcp, input-failed on failure | Same grant and encoded command limits. gmcp-off if not negotiated. Both send paths omit hidden bodies | 1442, 1681 |
| commit generation, revision | committed seq. Tail becomes line before the reply | Any participant. stale-tail on mismatch. Never split an unfinished character or escape | 2084, 2131 |
| disconnect generation | disconnecting. Session connection close and bye | Match current generation or not-connected. Ends session for everyone | 646, 2156 |
| resize columns and rows or neither | resized with applied. window event for changes told to the game | 1–65535 per dimension. Withdraw by omission. Only holder under follow lends. Fixed preset otherwise | 1645, 1681, 1729 |

## Cross-checks and remaining work

The packaged tests in test/ipc-examples.test.ts exercise annotations (60), drafts (105), topics (220), activities (261, 409), commands (296, 330) and lending (474) through the actual executable. test/kernel.test.ts checks suspension (113), slow readers (253) and simultaneous starts (235). Existing tests also cover terminal, storage, generation and replay failures outside these rows.

The error table lacked unknown-target, input-hidden, not-an-editor and stale-draft even though the feature sections describe them. The backlog entry omitted editor queues. The provider acknowledgement for completions and the status/acquire race needed explicit descriptions. Phase 2 updates documentation only for these existing behaviors and the unknown-field hazard.

Before extending delivery, add overload cases for stalled editors, draft fan-in and the notice count cap. None establishes a safe byte limit for larger messages. The parser examples cover one valid shape each, not all optional field combinations. The same-code baseline cannot demonstrate interoperability with a future kernel. Keep the pinned peer and rerun every supported combination once production code changes.
