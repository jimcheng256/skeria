# Workplan: inspect saved sessions

Approved and completed 2026-12-21 · [Handoff](../../handoff.md) · [Architecture](../../architecture.md) · [Client protocol](../../../docs/client-protocol.md)

## Goal

Use the same command on Skeria journals from different games. A maintainer should be able to see where recording, rendering or protocol handling merits investigation. A client author should be able to tell which signals a session actually supplies, locate examples by sequence number and decide what to observe live. Game-specific interpretation and tools live in separate projects.

## Command and data

Use `ske inspect SESSION` for a readable report and `ske inspect SESSION --json` for a single structured report with an explicit schema version. Use the same saved-session lookup and history reader as `ske replay`. A running session is inspected through the stored history visible to that read. Report the sequence coverage and whether a close was observed. An absent close can mean the session is still running or its end was never saved. Missing fields in older records, such as client attribution, mean unknown.

Read in sequence order and aggregate as records arrive, with bounded distributions, ranked examples and optional inventories. Define their limits and disclose overflow. Include denominators and units. Report gaps and their reasons under the history reader's semantics. Any integrity claim is limited to the records and gaps that reader exposes. Use recorded timestamps for descriptive timing, accounting for wall-clock jumps and lines timestamped at their first byte. Keep sequence numbers as the authoritative ordering and the way back to replay.

## What to measure

| Area | Measures | What the reader can decide |
| --- | --- | --- |
| Coverage and recording | Sequence bounds, event counts by kind, gap ranges and missing counts by reason, connection open and close, diagnostics | Whether the sample can support a conclusion and where to start investigating |
| Storage | Session storage size as reported by the store, serialized event bytes by kind, line text UTF-8 bytes, estimated span and control field bytes | Which records drive storage costs and whether to investigate compression or representation. Serialized bytes are an estimate of record size and have a separate label from on-disk bytes and memory cost |
| Lines and presentation | Ending counts, empty lines, length distribution in stated units, longest lines with sequence references, span density and control kinds, including unknown or broken controls | Whether to prioritize wrapping, styling or parser work, and which stretches to replay for rendering examples |
| Protocol and client signals | Telnet option transitions by side and number, reported charset and window sizes, exact GMCP package names and directions, counts and payload byte totals, client attribution and control changes where recorded | Which events an observer can subscribe to. An enabled option and messages actually received are distinct observations. No messages in a sample leaves server capabilities open |
| Prompt and command flow | Recorded ending categories, queued inputs, ECHO omissions and recorded write failures. Count lines appended after an input whose first-byte timestamp precedes that input, with bounded examples in the same connection generation | Whether to investigate a client-side prompt heuristic. This ordering pattern is a clue that also occurs with other partial output. It provides neither a prompt label nor a delivery acknowledgement |
| Workload | Line and UTF-8 text-byte counts in defined recorded-time buckets, peak buckets and their sequence references, line-length and style-density distributions | How to shape synthetic fixtures and benchmarks. Journal timestamps and counts do not measure wire throughput, rendering delay or processing time |

Reports show counts, classifications and references. Use replay for original event bodies. Where a metric requires data the journal cannot supply, explain the limit. For example, the journal contains finished lines and recorded endings, while intermediate tail revisions and their timing exist only on a live subscription.

## From a report to a client

Document two generic workflows with synthetic examples.

1. For a structured observer, inspect GMCP received by exact package name, then read the cited messages with `ske replay --json` for payload shape. Build the observer externally against the existing subscription protocol. Handle gaps explicitly and wait for the `live` marker before taking actions.
2. For a text or prompt observer, use endings and sequence references to find candidate lines in saved history. Validate any game-specific pattern externally against replayed lines, then use a local fixture to exercise the live tail. An external client can use the existing `commit` request with the tail's generation and revision if it chooses to mark a recognized prompt. Replay cannot validate the timing or revisions of live tails.

The command itself reads saved history without an IPC connection or upstream access. This plan uses the existing journal and client protocol. Arbitrary log import, report comparison, export, new replay filters, and game-specific analyzers are separate work.

## Increments and review boundaries

0. **Plan review.** The user approved the core report before implementation.
1. **Core report.** Add session lookup, a streaming summary, readable and versioned JSON output, and the initial coverage, storage and line metrics. Document the command in `docs/usage.md`. Reviewed and committed in `c89efbe`.
2. **Signals and workload.** Add the protocol, client, prompt and timing metrics above. Metric units, bucket semantics and example limits are described below. Implemented and tested in `961cfd5`.
3. **Client workflows.** The [usage guide](../../../docs/usage.md#find-data-for-an-external-client) covers structured and text observers, sequence lookups, and converting the reported workload into synthetic fixtures. The protocol guide links to it. Documented in `961cfd5`. The user tested the report and approved closing the plan.

## Verification

- Exercise empty and older histories, gaps of each reported reason, a partial final record, and a concurrently appended journal. Verify coverage, missing counts, and the meaning of an unseen close.
- Test multibyte text, empty and long styled lines, ECHO omissions, GMCP in both directions, missing attribution, option changes without traffic, input write failures, and line timestamps that precede intervening events. Include fixtures with GA or EOR and with no marked prompts.
- Check that summaries and example selection are deterministic for a fixed input. Exercise high diversity in package names and sustained volume to verify aggregate bounds and overflow reporting.
- Run packaged CLI tests for text and JSON, session lookup, and errors, using local synthetic fixtures. Run `npm run check` before handoff.

The full check passed, including 114 packaged tests. A synthetic scan ran while records were appended, and two subsequent scans of the fixed 80,000-event journal returned identical JSON. The saved-history test and synthetic replay checks were read-only.

## Core report decisions

- Keep one counter per supported event kind, ending and control meaning, with an `other` counter for values the reader accepts but the report does not recognize. Report missing line text separately.
- Use fixed Unicode code-point length buckets, retain up to ten longest nonempty lines (earliest sequence breaks ties), and retain the first ten gap ranges alongside totals by reason.
- Measure stored bytes separately from the streaming read. A live report can include a partial final record and the stored byte count can cover newer writes.

## Signal report decisions

- Keep the first 128 entries per option, package and client inventory and show how many events fall outside it. Cap option-transition, charset, window and earlier-line examples at ten each.
- Match the first line after the most recent text input in the same generation, clearing the comparison at a gap or connection event. The first-byte timestamp comparison surfaces prompt candidates and applies no game-specific rule.
- Measure peaks in UTC seconds using the line timestamps the journal actually has. Close a bucket as soon as the scan sees a later second. Count and skip lines that fall in a closed or earlier second. This preserves bounded memory and discloses exclusions.
