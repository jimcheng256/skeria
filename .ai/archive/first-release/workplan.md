# Skeria implementation workplan

Complete, archived 2026-12-19 · [Overview](../../overview.md) · [Architecture](../../architecture.md) · [Decisions](../../decisions.md)

Each stage ends with a demonstrable result. Record evidence, decisions and invariants in /.ai/. Keep sanitized test fixtures alongside tests. Use local servers throughout. The first release ends at stage 8.

## Commits

| Stage | Commits |
| --- | --- |
| 0 | `c263b10`, `87bad0b` |
| 1 | `8c858a8` |
| 2 | `e47572a` |
| 3 | `109259e`, and `30d24a9` for the txiki.js bug report |
| 4 | `5c9c1a4` |
| 5 | `f088128` |
| 6 | `2fc5a40` |
| 7 | `06e9462` |
| 8 | `06d4621` |
| 9 | `2baafe1` for the plan, `4f0e0d3` (9a), `8e2b93d` (9b), and `ec4f0e1` after the first live test |

## 0. Establish the baseline

- Review Knit parser tests, Loupe records, Atlantis client requirements and Atelier process conventions. Inventory reusable fixtures, assumptions tied to Node and behaviors that should deliberately change.
- Describe a short synthetic session with a greeting, negotiation, prompts without a newline both with and without GA or EOR, user command, unsolicited output and disconnect. Specify expected events and exact outbound bytes separately.
- Target macOS on this machine with txiki.js 26.11.0. Set measurable targets for interactive latency, memory, catch-up time and binary size.

**Exit** — Agree on the fixture, initial protocol scope and measurement method. No live account is needed.

## 1. Prove the runtime and lifecycle

- Build a minimal strict TypeScript to ESM pipeline with TypeScript and `@txikijs/types` as local dev dependencies. Run the same probe from source and as a txiki.js executable on this machine, with Node and development tools removed from the PATH.
- Add Prettier and ESLint with TypeScript rules as local dev dependencies. Provide scripts for formatting, linting and type-checking, and run them before every handoff.
- Exercise TCP connect, read, write, cancellation, half-close, signal handling, file append and flush, clock access and local IPC. Measure behavior with a blocked peer. Check which Web Streams features actually work in this build.
- Compare foreground execution under a supervisor with detached child launch. Test terminal closure, inherited descriptors, log destination, startup acknowledgement, duplicate starts and stale endpoint cleanup. Document unsupported operations and adapter choices.

**Exit** — A packaged echo probe survives terminal closure under the selected launch model, reports startup failures and shuts down cleanly. Reconsider runtime choice if essential I/O cannot be bounded.

## 2. Build a deterministic upstream harness

- Create a loopback fixture server that controls chunk boundaries, delays reads, closes mid-message and records client writes. Inject clocks for timeout tests.
- Implement a transport adapter and explicit idle, connecting, connected, closing and closed transitions. Give each connection a generation. Cancel obsolete callbacks and serialize writes.
- Begin with explicit reconnect. Discard pending commands from the old generation.

**Exit** — Repeated connect, cancel and reconnect cycles leave no sockets or timers behind. A delayed write cannot cross to a replacement connection.

## 3. Implement the protocol in layers

- Start with a pure incremental Telnet tokenizer. Test literal IAC, incomplete commands, option negotiation, bounded subnegotiation and malformed input.
- Add independent local and remote option state, refusal of unsupported options and loop prevention. Exercise ECHO, SGA and prompt markers as candidate first options.
- Handle NVT line endings, streaming UTF-8 decoding and outbound escaping. Preserve partial lines and ANSI data. Treat GA and negotiated EOR as distinct signals, and emit prompt events only for them. Avoid waiting for a newline before publishing text.
- Evaluate NAWS, TTYPE, CHARSET, GMCP and compression, and refuse them for the first release. Stage 9 adds them.

**Exit** — Every single split point and randomized multi-split runs produce equivalent content and controls after adjacent text fragments are combined. Negotiation replies match expected bytes.

## 4. Define the session record

- Specify version, session identity, generation, sequence, time, direction, event kind and payload. Keep command correlation separate from game interpretation.
- Record outgoing command bodies in full so observers can rebuild state from history. The one exception is input sent while the server has ECHO enabled: record the event without its body. Keep fixtures synthetic.
- Record server output as whole lines. Publish the unfinished tail live, outside the history.
- Implement an in-memory journal and read-only replay iterator. Use it to compare recorded events with the baseline fixture.

**Exit** — Sequence order survives interleaved input and output. Replay produces zero socket writes. Input sent under ECHO is recorded without its body.

## 5. Make history recoverable

- Put storage behind a format-neutral interface that receives already numbered events.
- Prototype append-only JSONL with a bounded writer, rotation, cursor lookup and recovery of a truncated final record. Distinguish tail damage from interior corruption. Compare SQLite if indexing, atomicity or throughput warrants it.
- Decode history files with `Utf8Filter`, not the runtime's `TextDecoder` ([decision 20](../../decisions.md)), so a damaged record cannot corrupt the ones after it.
- Leave flush strategy, retention and disk-space limits as [future concerns](../../decisions.md#future-concerns). Specify how a restart avoids reusing a previously published identity. Give each kernel run a new session ID, separate from its friendly name, and keep earlier sessions readable.
- Inject slow storage, full disk, permission loss and forced termination. Make recording health visible even when the journal cannot accept events. Record known gaps and mark unknown loss explicitly.

**Exit** — Restart reads all confirmed durable events in order. A damaged record never silently disappears. Demonstrate the agreed failure policy and measure recovery time.

## 6. Deliver read-only JSONL

- Select local transport from stage 1. Restrict access before sharing history. Define version negotiation, request IDs, errors, maximum frame bytes, subscription filters and cursor behavior.
- Decode client messages with `Utf8Filter`, not the runtime's `TextDecoder` ([decision 20](../../decisions.md)).
- Implement status, subscribe, catch-up and unsubscribe. Test fragmented UTF-8, multiple records per read, invalid objects, unknown versions and expired cursors.
- Before exposing partial lines, add an escape-sequence filter between UTF-8 and line endings, following Atlantis. It holds an unfinished sequence until it is complete, so neither the tail nor an event ends partway through one. Set a length limit, and let a newline or a new escape end a broken sequence so it cannot hide the text after it. Pass styling through. Decide then whether clients receive raw sequences or parsed styles.
- Publish partial-line events as more of an unfinished line arrives. Give each one the line's text so far, when the line started and a revision that changes with every update. They are live only: they have no sequence number and are not replayed, but a new subscriber receives the current one. A slow client may skip to the latest.
- Bound per-client memory by bytes. Test concurrent replay and live arrivals, forcing overflow during the handoff. Provide a small command-line tail client.

**Exit** — Suspend one reader while another follows live output. Memory stays within budget. The resumed reader recovers the expected sequence or receives an explicit gap.

## 7. Add controlled input

- Implement acquire, release, takeover and send. Any client may take over without the holder's cooperation; notify the previous holder. Scope a grant to a client and connection generation. Validate again when dequeuing. Keep kernel negotiation independent of user command ownership.
- Let a client commit the partial line as a recognized prompt. The request names the generation and revision that the client saw. If more text has arrived or the line has already ended, refuse it, so a late request cannot divide a line. Record a distinct ending for such lines. This needs no command authority, because it sends nothing to the server.
- Define acknowledgements, duplicate request handling and ambiguous write failures. Reject stale grants and read-only send attempts. Avoid reconnect retries.
- Add a `disconnect` request. A session ends with its connection ([decision 27](../../decisions.md)).
- Build a minimal interactive client. Exercise two contenders, paused writers, explicit takeover, disconnect during write and history replay while a live writer is attached.

**Exit** — The fixture server sees exactly the authorized commands in order during normal operation. Faults yield explicit uncertainty without automatic resends. Replay and revoked clients cannot issue writes through their old grants. A recognized prompt is committed once, ahead of its answer, and a request based on an outdated partial line changes nothing.

## 8. Demonstrate independent clients and package

- Run a terminal client and a separate observer against the packaged kernel. Let the observer derive a synthetic room change for a small status or map display. Keep its checkpoint outside kernel state.
- Pause, kill and restart each consumer. Close every pane and reattach. Test an interactive session while history rotates. Measure latency, queue peaks, process memory and replay throughput against stage 0 targets.
- Run the full fixture suite against the distribution artifact. Write human-facing startup, attach and recovery instructions in /docs/. State that only input sent under ECHO is omitted from history. Record unresolved limitations in /.ai/.

**Exit** — From a clean installation, reproduce the overview scenario with one upstream login, uninterrupted negotiation, recoverable history and no duplicate movement. Publish measurements with the tested platform and runtime version.

## 9. Add optional protocols

Likely the next work after the first release, and before any experiments with live remote servers.

The [approved plan](stage-9-optional-protocols.md) has the details.

- 9a: accept TTYPE with MTTS, CHARSET and NAWS. Describe Skeria from one set of defaults that code can replace before connecting.
- 9b: ask for GMCP on connecting, and send `Core.Hello` once it is on. Record every message as an event. Let the client in control send messages. Keep their meaning out of the kernel.
- Keep MCCP2 refused.
- With CHARSET negotiation, add a bytes-to-code-point filter for every other multibyte encoding we choose to support. Each takes the UTF-8 filter's place in the [filter chain](stage-3-telnet.md#filter-chain), keeps its own buffer and emits only complete code points. Accept only encodings that have such a filter, and define what happens to held bytes when the encoding changes mid-stream. Encode outgoing commands to match, including escaping any 0xFF byte as IAC IAC.
- Define a size policy and local fixture tests for each before enabling it.

**Exit** — Each enabled option passes the stage 3 split tests and can be refused or turned off without disturbing the session.

## Follow-up experiments

Start experiments with live remote servers only after stage 9, and only with the user's explicit approval.

Evaluate pi-tui in a separate frontend process, including a Node-hosted option if necessary. Try a multiplexer over a private remote terminal connection before designing WSS. Add richer observer, mapper and scripting protocols one consumer at a time. Revisit multi-session supervision only after measuring the cost of one process per session.
