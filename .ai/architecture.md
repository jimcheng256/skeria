# Skeria architecture

Draft for review · [Overview](overview.md) · [Workplan](workplan.md) · [Decisions](decisions.md)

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
2. **Protocol boundary.** Parse Telnet control bytes before decoding text. Preserve state across reads, including escaped IAC, subnegotiation and partial characters. Handle negotiation replies inside the kernel. Separate decoded text, prompt boundaries, option events and structured extensions. Keep terminal styling available to renderers. Record whole lines, and publish the unfinished tail separately. Mark a line as a prompt only for GA or negotiated EOR. Avoid inferring room names or command outcomes.
3. **Ordering.** Serialize events through one session sequencer. Record the connection generation so a reconnect is visible. Sequence numbers describe kernel observation order. They cannot establish which command caused an interleaved server message.
4. **Journal.** Record commands and output in full, except the body of input sent while the server has ECHO enabled. Keep a recoverable sequence of transcript events with explicit gaps. Start with append-only JSONL if recovery and lookup costs are acceptable. Evaluate SQLite against the same replay interface. Define the difference between queued, written and durable before claiming crash guarantees.
5. **Delivery.** Give each subscriber its own position in the history and its own writer. A lagging client reads older events from disk, so it needs no queue and is never disconnected for being slow. See [stage 6](stage-6-read-only-service.md#delivery). A stalled journal needs a separate policy. On storage failure, keep the connection interactive, signal degraded recording and report lost ranges on recovery. See [stage 5](stage-5-durable-history.md).

## Proposed local contract

Use UTF-8 JSON objects delimited by LF. Bound frame sizes before parsing. Prefer a per-user Unix socket where supported. Evaluate authenticated loopback TCP for portability. Do not expose a remote listener by default.

Illustrative exchange, one object per line, with the client sending the first request and the kernel sending the remaining records:

```jsonl
{"v":1,"id":"a","op":"subscribe","after":41}
{"v":1,"type":"subscribed","id":"a","session":"01a28d88-…","through":42}
{"v":1,"type":"event","replay":true,"event":{"v":1,"session":"01a28d88-…","seq":42,"time":"…","generation":1,"kind":"line","ending":"newline","text":"North exit"}}
{"v":1,"type":"live"}
{"v":1,"type":"event","replay":false,"event":{"v":1,"session":"01a28d88-…","seq":43,"time":"…","generation":1,"kind":"line","ending":"ga","text":"> "}}
```

The read-only part is built; [docs/client-protocol.md](../docs/client-protocol.md) is its reference. A subscription is only a position in the history, so there is no queue to overflow and no seam between replayed and live events. Scope cursors to a unique session ID for each kernel run, separate from the friendly name. Let clients read earlier sessions' history read-only. Clients checkpoint after processing and tolerate duplicates across reconnects.

Separate requests and replies from transcript events. Start clients read-only. All local clients are trusted. Grant one writer at a time and let any client take over without the holder's cooperation. Notify the previous holder, revoke grants on client disconnect or upstream reconnect, and reject stale grants at dispatch. Distinguish acceptance, socket write and server response. Never retry ambiguous commands automatically. Replay has no path to the transport writer. External automation must also suppress actions while catching up, and act only on whole lines or on a tail it recognizes as a prompt.

## Decisions still open

- Which Telnet options and character sets belong in the first compatibility target.
- Retention and durability limits, deferred in the [decision record](decisions.md#future-concerns).
- Whether future remote clients need WSS once remote terminal access has been tried.
