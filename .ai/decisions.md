# Skeria decision record

Decisions confirmed by the user. They take precedence over draft text in the other planning documents.

## 2026-12-19: First-pass scope

1. **Privacy handling is limited to Telnet ECHO.** While the server has ECHO enabled, record and publish that input was sent but omit its body. Record all other commands and all server output in full. Build no other redaction or canary checks, and do not raise further questions about sensitive data in the journal. The repository rules against committing credentials and session captures still apply, and fixtures stay synthetic.
2. **Prompt events need an explicit signal.** Emit `prompt` only for GA or negotiated EOR. Publish unterminated text promptly as `text`, with no timeout or pattern heuristic in the kernel. Observers may infer prompts. Fixtures cover both signalled and unsignalled prompts.
3. **Upstream TLS is out of scope.** Support plain TCP only. Do not probe TLS or let it influence runtime or adapter choices.
4. **Lodo is a toolchain reference only.** Its `package.json` (`../lodo/package.json`) shows how txiki.js types and TypeScript are installed. Do not consult the project for code examples or direction.
5. **macOS on this machine is the only target.** Pin txiki.js (`tjs`) 26.11.0. Linux comes later.
6. **All clients are trusted.** Skeria is single-user and local-only. One client holds command authority at a time, and any client may take it without the holder's cooperation. Notify the previous holder and reject its stale grant. A reconnect also clears the grant.
7. **History survives a kernel restart.** Each kernel run gets a unique session ID, separate from its friendly name. Cursors are scoped to that ID. Clients may read earlier sessions' history read-only.
8. **Skeria's plans are definitive.** Knit, Loupe, Atlantis and Atelier are precursors from which Skeria intends to diverge. Where their code or plans conflict with Skeria's, follow Skeria's. Use them as evidence, not as requirements.
9. **Prettier and ESLint are the code quality checks.** Add both with the first code in stage 1, as local dev dependencies, alongside the strict type-check. Run all three before handoff.
10. **The kernel runs as `serve` or `start`.** `serve` stays in the foreground. `start` launches the same command detached with `setsid` and returns once it is ready or has failed. `flock` prevents duplicates. The macOS calls stay in `src/runtime/darwin.ts`. See [stage 1](stage-1-runtime.md#launch-model).
11. **Optional Telnet protocols come right after the first release.** GMCP, CHARSET, TTYPE, NAWS and MCCP2 stay refused through stage 8. They are the likely next work after it, before any further experiments with live remote servers. See [stage 3](stage-3-telnet.md#options-evaluated-and-left-off) and [stage 9](workplan.md#9-add-optional-protocols).

## Toolchain observations, 2026-12-19

- Lodo declares `typescript` ^6.0.3 and `@txikijs/types` ^26.4.0 as dev dependencies, and bundles with `tjs bundle src/main.ts dist/bundle.js`. No global `tsc` is needed.
- The installed `tjs` reports v26.11.0. Check that the types version chosen for Skeria matches this pinned runtime.
- Skeria pins `typescript` 6.0.3, because `typescript-eslint` 8.76.0 does not support TypeScript 7, and `@txikijs/types` 26.11.0, which matches the runtime. See [stage 1](stage-1-runtime.md).
