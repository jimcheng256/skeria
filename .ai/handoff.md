# Skeria design decisions and implementation handoff

Planning baseline [f7bf14e](https://github.com/jimcheng256/skeria/commit/f7bf14e787b313e9286ff57fd8bc3e6aa279ee47) · 2026-12-19

Read [AGENTS.md](../AGENTS.md), then the [decision record](decisions.md), the stage 0 [baseline](stage-0-baseline.md) and [fixture](stage-0-fixture.md), the findings from [stage 1](stage-1-runtime.md), [stage 2](stage-2-transport.md), [stage 3](stage-3-telnet.md), [stage 4](stage-4-session-record.md), [stage 5](stage-5-durable-history.md), [stage 6](stage-6-read-only-service.md), [stage 7](stage-7-controlled-input.md) and [stage 8](stage-8-independent-clients.md), the plan for [stage 9](stage-9-optional-protocols.md), [overview](overview.md), [architecture](architecture.md) and [workplan](workplan.md). This note preserves the reasoning behind those drafts. At this baseline the repository contains planning material only. No runtime probe, parser, package or test suite has been delivered. Start with stage 0 unless later commits show progress.

## Decisions to carry forward

- **The session outlives its clients.** A player can close every pane and reconnect to the same live world connection. The kernel owns upstream Telnet state, command dispatch and ordered transcript history. A journal helps recover history after a crash. It cannot restore a lost TCP connection or guarantee the character is still logged in.
- **Process isolation is a user requirement.** The observer, mapper and script host must each be independently suspendable, debuggable and restartable. Separate modules sharing the kernel event loop would still freeze together at a breakpoint. Even separate processes can stall the kernel if it awaits their replies or blocks on a full pipe. No consumer belongs on the critical path for negotiation or interactive input.
- **Keep the kernel game-agnostic.** Decode wire protocols in the kernel. Let an observer infer rooms, combat, command outcomes and freshness of world facts. Let a mapper own its map and a script host own its actions. A replacement observer should be testable against recorded traffic with no live account.
- **Use one machine interface for independent clients.** Start with local JSONL for observation and explicit control. A traditional-looking client can render the stream and send commands. Supporting arbitrary downstream Telnet clients would add another negotiation, encoding and rendering boundary. Defer that compatibility work unless a concrete client needs it.
- **Target txiki.js first.** Use strict TypeScript, ESM, Web APIs and Uint8Array at byte boundaries. Isolate runtime dependencies. Node is available as a tooling or separate frontend choice. A small standalone executable is a goal whose size and portability still need measurement.

## Lessons from the design discussion

| Reference | Consequence for Skeria |
| --- | --- |
| Knit and Loupe | Preserve the value of shared sessions and inspectable traffic. Inventory which existing records can reconstruct ordering, direction and prompts before designing an importer. A diagnostic log alone may omit information required for replay. |
| Atlantis | A GUI may want semantic events, styled text and script debugging independently. Avoid baking terminal dimensions, rendered rows or one scripting engine into the session record. |
| Atelier, Plan 9 and Xi | Borrow the separation of independently useful programs and an explicit protocol. A MUD keeps sending data even when no view is attached. Make history, lag and reconnection part of the contract. No dependency on an editor protocol or filesystem service is implied. |
| Pi TUI, kitty, rex and Zellij | The terminal and multiplexer can supply windows and PTYs. Each pane can run its own client. Test a main view, status view and map this way before building layout management. Remote terminal access over a tailnet is a candidate deployment, not a kernel dependency. |

These are design takeaways. Verify current reference code during stage 0 before claiming compatibility or copying behavior. Keep related repositories read-only.

## Failure cases that should shape the implementation

1. **Fragmented traffic.** A socket read can end inside a Telnet escape, a multibyte character or a prompt. Keep bytes until Telnet framing is resolved, decode text incrementally and preserve prompt signals independently of line endings. Terminal grapheme segmentation and cell width belong in the renderer. Missing Intl.Segmenter support in a candidate frontend runtime need not block the daemon.
2. **Interleaved output.** A room event can arrive halfway through a command response. Sequence numbers establish observation order. Keep request IDs for control replies and leave uncertain causal attribution to the observer.
3. **Paused consumer.** Stop an observer long enough to exhaust its queue. Continue answering Telnet negotiation and accepting authorized input. Bound memory per client, allow disconnection and resume from the last processed cursor. Surface missing history explicitly so a mapper can mark its state stale.
4. **Catch-up races.** While replaying through a captured high-water mark, retain subsequent live events within a bound. Test the exact transition with a new arrival. Handle duplicates after reconnect. Rebuilding state must never repeat a movement command. Exercise this both in the kernel and in an external script host.
5. **Lost command acknowledgement.** A write can reach the server before a client sees its acknowledgement. Report uncertainty and avoid automatic resends. Invalidate queued work on control transfer or connection replacement. A paused former writer must not regain authority just by resuming.
6. **Sensitive traffic.** A password may appear in an outbound command, a server echo or a diagnostic dump. The only handling planned is to omit the body of input sent while the server has ECHO enabled. Telnet ECHO does not identify every secret; that limitation is accepted.

## Draft choices and evidence needed

| Stage | Starting proposal | What should settle it |
| --- | --- | --- |
| 0–1 | One process per session, foreground under a supervisor | Compare with self-detachment in a packaged build. Check terminal closure, inherited handles, signal handling, readiness, stale endpoints and duplicate starts. |
| 1–2 | Small socket adapter using available stream APIs | Test the actual txiki.js version for cancellation, partial writes, blocked peers, half-close and memory bounds. Similar Web Streams interfaces do not establish identical Node behavior. |
| 1, 6 | Per-user Unix socket, authenticated loopback TCP fallback | Verify platform support, endpoint permissions and peer access. JSONL defines framing only. Revisit WSS if remote terminal access proves insufficient. |
| 3 | Minimal negotiation and incremental UTF-8 first | Select options and legacy encodings from fixtures. Treat compression transitions and structured extensions as separate compatibility work. |
| 4–5 | Append-only JSONL journal | Compare recovery, seeking, rotation and durability costs with SQLite. IPC and storage may use different formats. Decide whether to continue play during recording failure and how to report loss. |
| 6–7 | Read-only by default, one transferable writer | Test manual takeover from a suspended script. Decide whether concurrent writers are actually necessary. The sample JSONL exchange remains illustrative. |
| 8+ | Independent terminal frontend | Probe Pi TUI dependencies, raw terminal handling, Unicode and resize behavior in its own process. A Node-hosted UI remains an option. |

## First coding session

1. Inspect the checkout, branch, working tree and newer notes. Confirm the authorized increment under AGENTS.md. This handoff records context and grants no new implementation or push permissions.
2. For stage 0, inventory reference fixtures and document gaps. Use macOS with txiki.js 26.11.0 and choose measurable limits. Record these decisions and their evidence under /.ai/. Reserve /docs/ for human-facing material.
3. Write a synthetic dialogue with negotiation, a split character, prompts without LF both with and without GA or EOR, a command, interleaved unsolicited output and a disconnect. Specify expected protocol replies as bytes separately from expected transcript events. Include a replay pass with zero upstream writes.
4. Review the fixture and targets against the stage 0 exit criteria before proceeding to the packaged runtime probe. Use local fixture servers only unless the user explicitly approves live access.
5. At handoff, record the last completed stage, exact checks and outcomes, unresolved risks and next reproducible step. Distinguish measured results from proposals.
