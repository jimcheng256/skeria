# Phase 2½ developer workspace preview

Draft for review, 25 December 2026. Follow the agreed phase 2½ in the coordinating client workplan. Phase 2 tests landed locally as 8e2668c and the inventory as a17eb6d on refactor/client-protocol.

1. Compare a wrapper accepting a game name with profile selection. Reuse the configured game and existing play entry point. Keep ordinary CLI behavior unchanged.
2. Make a dry-run-only Node 26 example. Verify explicit argument arrays and executable discovery using local stubs. Describe fresh, running and partially available workspaces without running any tool or opening a socket.
3. Run checks and review the interface before any commit. Defer actual launcher integration, readiness checks and layout to phases 7–8. No kernel changes, automatic starts, supervisor, implicit commands or Rex dependency.

## Decision to review

A single external wrapper taking NAME is enough for one fixed layout. It remains the least work if the commands never vary. A named profile is useful when two sets of clients or launcher arguments share a configured game, and permits a reviewable list before running anything. Use a separate workspaces.toml beside config.toml. Older CLIs reject new config keys. A new top-level command would also capture a valid game name. Keep this as developer tooling while comparing the two approaches.

The future launcher would receive a discrete game argument and the plan on standard input. It owns terminal layout and duplicate detection. Only ske play should start or join the game. On reattachment distinguish a running kernel from surviving clients. Treat an existing client as reusable only after verifying its session and identity. A running-session preview is a scenario, never an attach-only guarantee. Ctrl-R must not spawn a new workspace. Client failures should leave play available. No automatic retries of side effects.

## What the preview establishes

The selected profile supplies a game, launcher argument vector and optional named clients. The example reads both files from the existing configuration directory and appends the game name once to each command. It prints JSON only. No shell expansion, live detection or launch path. The Node example ran with only filesystem read permission granted.

| Scenario | TUI | Observer | Viewer |
| --- | --- | --- | --- |
| dev | start-and-join | attach | attach |
| dev --running --reuse observer | join | reuse | attach |
| Same scenario without viewer executable | join | reuse | missing, exit 1 |

The launcher consumes one plan per explicit request in the proposed design. The preview cannot prove a particular terminal launcher will accept the plan, guarantee a client is running, or test post-launch failure recovery. Defer these to the later workspace smoke tests. Review whether the separate profile earns its place before adding any CLI surface.
