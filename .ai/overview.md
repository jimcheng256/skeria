# Skeria project overview

Draft for review · [Architecture](architecture.md) · [Implementation plan](workplan.md) · [Decisions](decisions.md)

Skeria keeps a MUD session alive while the programs using it come and go. A player can close a terminal, restart a mapper under a debugger, and attach again without logging back into the game. Persistence here means independence from clients. A daemon crash or network failure can still end the upstream connection.

## A session in use

A player starts Skeria and connects to a world. In separate terminal panes they open a command line with scrolling output, a status display and a map. The command line can send input. The other panes subscribe to events. A game-specific observer turns output into facts about rooms and combat. The mapper can consume those facts independently.

The player pauses the observer at a breakpoint. Telnet negotiation, journaling and interactive play continue. When the observer resumes, it requests events after its last processed position. If history has expired, it can tell the player that its state is incomplete. Replaying the walk through a dungeon must never walk the character through it again.

## Design lineage

- **Knit and Loupe** supply the starting problem of sharing a connection and a record of traffic. Make ordered history useful to live clients, offline tools and tests.
- **Atlantis** motivates keeping presentation and scripting replaceable. A native GUI and a terminal client should be able to share a session without sharing a renderer.
- **Atelier and the Xi discussion** inform the choice of small, independently inspectable programs with explicit messages. Skeria owns the session even when every consumer is absent.

These are design influences. Compatibility with their code or wire formats is outside the initial scope.

## First useful release

Demonstrate a packaged txiki.js process, one upstream Telnet connection, a replayable transcript, and two local JSONL clients. One client sends commands and the other can disconnect and catch up. Prove this against a scripted local server with no real credentials.

Upstream TLS, privacy filtering beyond ECHO, platforms other than macOS, a full downstream Telnet server, embedded automation, a window manager and a public network endpoint are outside this milestone. A multiplexer such as rex or Zellij can arrange the panes. Remote access can initially reuse a remote terminal session. A particular multiplexer, UI library or private network should never be required by the kernel.
