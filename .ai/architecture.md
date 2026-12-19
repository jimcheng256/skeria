# Skeria architecture

Draft for review · [Overview](overview.md) · [Workplan](workplan.md)

## Ownership and process boundaries

Proposed starting point: one foreground kernel process per session, optionally launched by a supervisor. Each process owns its upstream socket, protocol state, event sequence, journal and command authority. A separate launcher could manage many sessions later.

```text
                         remote MUD
                             ⇅ Telnet
              ┌──────── session kernel ────────┐
              │ transport ⇄ protocol machines  │
              │       ↓              ↑         │
              │ ordered events    input gate   │
              │       ↓              ↑         │
              │ journal → local JSONL service  │
              └────────────────────────────────┘
                   ⇅          ↓          ⇅
              terminal     observer    script host
                              ↓
                         mapper / status
```

The observer owns world-specific interpretation. Its output contract with downstream tools can evolve separately. The script host needs explicit command authority to act. None of these processes participates in acknowledging upstream reads.

## Inside the kernel

1. **Runtime boundary.** Put txiki.js sockets, timers, file operations, signals and process lifecycle behind small adapters. Keep protocol machines in strict TypeScript with ESM and byte arrays. Test runtime behavior in the packaged executable as well as under development tooling.
2. **Protocol boundary.** Parse Telnet control bytes before decoding text. Preserve state across reads, including escaped IAC, subnegotiation and partial characters. Handle negotiation replies inside the kernel. Separate decoded text, prompt boundaries, option events and structured extensions. Keep terminal styling available to renderers. Avoid inferring room names or command outcomes.
3. **Ordering.** Serialize events through one session sequencer. Record the connection generation so a reconnect is visible. Sequence numbers describe kernel observation order. They cannot establish which command caused an interleaved server message.
4. **Journal.** Apply privacy policy before persistence or publication. Keep a recoverable sequence of transcript events with explicit gaps. Start with append-only JSONL if recovery and lookup costs are acceptable. Evaluate SQLite against the same replay interface. Define the difference between queued, written and durable before claiming crash guarantees.
5. **Delivery.** Give each subscriber a bounded queue and independent writer. Disconnect lagging clients with a resumable cursor when possible. A stalled journal needs a separate policy. Proposed default on sustained storage failure is to keep the connection interactive, signal degraded recording and report lost ranges on recovery.

## Proposed local contract

Use UTF-8 JSON objects delimited by LF. Bound frame sizes before parsing. Prefer a per-user Unix socket where supported. Evaluate authenticated loopback TCP for portability. Do not expose a remote listener by default.

Illustrative exchange, one object per line, with the client sending the first request and the kernel sending the remaining records:

```jsonl
{"v":1,"op":"subscribe","id":"a","session":"demo","after":41}
{"v":1,"reply":"a","through":42}
{"v":1,"session":"demo","generation":1,"seq":42,"kind":"text","text":"North exit","replay":true}
{"v":1,"session":"demo","generation":1,"seq":43,"kind":"prompt","replay":false}
```

Capture a high-water mark and register for subsequent events atomically. Replay through that mark, then drain buffered live events in sequence. On overflow, require resumption. Return the earliest available position for expired cursors. Clients checkpoint after processing and tolerate duplicates across reconnects.

Separate requests and replies from transcript events. Start clients read-only. Grant one writer at a time, revoke it on disconnect and reject stale grants at dispatch. Distinguish acceptance, socket write and server response. Never retry ambiguous commands automatically. Replay has no path to the transport writer. External automation must also suppress actions while catching up.

## Decisions still open

- Whether self-detachment adds enough value over a supervisor to justify platform-specific code.
- Which Telnet options, character sets and prompt signals belong in the first compatibility target.
- Whether to favor transcript completeness over continued play on storage failure. Choose retention and durability limits with measured costs.
- Whether future remote clients need WSS once remote terminal access has been tried.
