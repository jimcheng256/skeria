# Workplan for the client messaging demo

Approved and completed 2026-12-22. The demo, test, and walkthrough were committed in `bbe0bd3`.

## Goal

Give client authors a runnable example of posting, receiving, and replying to Skeria messages over its Unix socket. Use the local practice game to show how the same events appear in plain play, the TUI, and a bridged Telnet client.

## Demo

Add a small, game-agnostic Node TypeScript example under `examples/`, following the socket and JSONL conventions in the [room observer](../../../examples/room-observer.ts). Run two instances with distinct names. Each identifies itself, prints its client number, subscribes to `message`, and waits for `live` before accepting input.

- Post a broadcast with a topic and text. The sender prints the `posted` acknowledgement and its sequence number. The other demo instance and each connected viewer show the message.
- Reply from the receiving instance using the broadcast's sequence as `replyTo` and its sender's client number as `to`. The original poster receives the reply and the other viewers receive no live notice.
- Send a direct message to a number from `ske status` to show how a plain, TUI, or bridged Telnet viewer receives addressed notices. Show a rejected request for an unknown client number and keep the demo running.

Keep the example on the public [client protocol](../../../docs/client-protocol.md). Use explicit user actions to send messages. Handle replay and live events distinctly, and close the socket on exit. Keep the room observer as a map example. Use the existing practice game as a local fixture, with no game-specific behavior in the messaging example and no new dependencies.

## Increments and review boundaries

1. **Runnable example.** Add the example and a focused local integration test. Verify sender attribution, broadcast sender exclusion, direct routing, the reply reference, and the acknowledgement. Review the example and its command syntax before committing.
2. **Walkthrough.** Add a recipe to [the usage guide](../../../docs/usage.md) with the commands, expected notices, and a way to inspect the journal record. Exercise the recipe through plain play, the TUI, and a local Telnet bridge. Record any manual steps that remain and run `npm run check` before handoff. Review the walkthrough and evidence before committing or pushing.

Both increments proceeded together. The user reviewed the result and approved pushing it to `main`.

## Verification for review

The packaged integration test runs the example against the practice game with plain play, the TUI in a pseudo-terminal, and a Telnet socket through the bridge. It checks broadcast sender exclusion, direct reply delivery and its recorded sequence reference, a notice addressed only to Telnet, recovery from an unknown client number, and catch-up for a newly connected example client.

`npm run check` passed on 2026-12-22, including the runtime suite and all 115 packaged tests.
