# Agent instructions

These instructions apply throughout this repository.

## Workflow

- Skeria is a game-agnostic MUD session kernel.
- Start with `/.ai/handoff.md`, which says where things stand and what to read next.
- For significant feature work, or revisions beyond small, self-contained changes, work with the user to write a workplan in `/.ai/` first. Then keep work to the agreed increment; confirm the next increment and review boundary before implementing, committing, or pushing unless directed otherwise.
- When a workplan is finished, confirm that with the user, then archive it and its work-specific files under `/.ai/archive/`. Note the git commit hash of each code change they describe. When work is merged onto `main`, make sure that these hashes match the commits on `main`, and update any that changed.
- Inspect `git status` before changes; preserve existing user work. Stage explicit files, inspect the staged diff, and report checks run or omitted.
- Keep AI working documents (plans, notes, research drafts and handoffs) in `/.ai/`.
- Record decisions and invariants established during agentic coding in `/.ai/`. Mark proposals as drafts. Reserve `/docs/` for documentation intended for human readers, and update it with any change to commands, options, file locations or the client protocol.
- Refer to related projects (knit, Atlantis, loupe and atelier) without modifying them unless explicitly asked. They are precursor projects from which Skeria intends to diverge; Skeria's plans are definitive where they conflict.
- Keep anything specific to one game out of this repository, including test scripts.
- Never commit generated artifacts, dependency caches, credentials, private session data, or unsanitized captures.

## Implementation

- Target txiki.js 26.11.0 on macOS, on this machine only; Linux and Windows come later. Use strict TypeScript, ESM, Web-standard APIs and `Uint8Array`; isolate runtime-specific code. Keep Linux and Windows in mind when abstracting it, but do not let them block current work. Node.js 26 may be used for tooling and tests.
- Do not add or upgrade npm packages, including dev dependencies, without the user's explicit approval.
- Keep the kernel focused on transport, protocol processing, journal, IPC and command authority. Keep UI, game-specific interpretation, mapping and scripting out of the session kernel process.
- Preserve ordering, bounded queues, cancellation, backpressure and explicit control transfer. Replay must never send upstream commands.
- Limit privacy handling to Telnet ECHO: omit the body of input sent while the server has ECHO enabled. Privacy is not a major concern now; do not raise further questions about potentially sensitive data in the journal.
- Treat all clients as trusted: Skeria is single-user and local-only. Any client may take command authority.
- Use deterministic parser tests and local fixture servers; do not connect to live MUDs without explicit approval. Write unit tests for new code, including its boundary cases. Run `npm run check` before handoff.

## Git

- Use concise `type(scope): subject` commit messages.
- Do not attribute work to an AI agent. Leave out agent `Co-Authored-By` trailers, "Generated with" footers, and other agent or tool credits from commit messages and from pull request titles, descriptions, and comments. Do not set an AI agent as the commit author or committer.
