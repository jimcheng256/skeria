# Agent instructions

These instructions apply throughout this repository.

## Workflow

- Skeria is a greenfield, game-agnostic MUD session kernel. Keep work to the agreed increment; confirm the next increment and review boundary before implementing, committing, or pushing.
- Inspect `git status` before changes; preserve existing user work. Stage explicit files, inspect the staged diff, and report checks run or omitted.
- Keep AI working documents (plans, notes, research drafts and handoffs) in `/.ai/`.
- Record decisions and invariants established during agentic coding in `/.ai/`. Mark proposals as drafts. Reserve `/docs/` for documentation intended for human readers.
- Refer to related projects (knit, Atlantis, loupe and atelier) without modifying them unless asked.
- Never commit generated artifacts, dependency caches, credentials, private session data, or unsanitized captures.

## Implementation

- Target txiki.js first. Use strict TypeScript, ESM, Web-standard APIs and `Uint8Array`; isolate runtime-specific code. Node.js may be used for tooling and tests.
- Keep the kernel focused on transport, protocol processing, journal, IPC and command authority. Keep UI, game-specific interpretation, mapping and scripting out of process.
- Preserve ordering, bounded queues, cancellation, backpressure, privacy and explicit control transfer. Replay must never send upstream commands.
- Use deterministic parser tests and local fixture servers; do not connect to live MUDs without explicit approval. Run the relevant checks before handoff.

## Git

- Use concise `type(scope): subject` commit messages. Do not add AI attribution, agent author identities or generated-by trailers.
