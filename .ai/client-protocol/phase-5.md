# Phase 5 — Renewable loans

26 December 2026 · Local candidate. Coordinated by skeria-lostsouls/.ai/phase-5-client-protocol.md and its 5A audit and fixture design.

B's deterministic service harness confirmed that a call ending through timeout, cancellation or caller departure does not end its loan. An unleased grant survived another 11 seconds of simulated time. A late reply failed. Voluntary release preserved queued commands. A real SIGSTOP borrower could be displaced while its activity was stopping, without its cooperation.

The new opt-in loan binds a single outstanding challenge to the grant. Keep the existing released event path for TUI recovery. Leased departure and expiry invalidate queued writes. Ordinary release retains its contract. Calls and activities remain independent. No protocol traffic from a heartbeat enters history. Check the deadline even before delayed timer callbacks. Trial timings are two and ten seconds. Clock jumps forward can expire a lease early. Real machine sleep has not been exercised.

See docs/client-protocol.md, test/txiki/test-service.ts and test/suspended-loan.test.ts. Review before promotion. Keep interactive grants unchanged.
