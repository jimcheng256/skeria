# Skeria project overview

Updated 2026-12-23 · [Architecture](architecture.md) · [Decisions](decisions.md) · [Handoff and next steps](handoff.md) · User documentation: [usage](../docs/usage.md)

Skeria keeps a MUD session alive while the programs using it come and go. A player can close a terminal, restart a mapper under a debugger, and attach again without logging back into the game. Persistence here means independence from clients. A crash of the kernel or a network failure still ends the connection, and the session ends with it. The saved history stays readable.

The project is Skeria and its program is `ske`.

## A session in use

A player starts a session, which connects to a world in the background. In separate terminal panes they open `ske play` to read and type, a status display and a map. One client at a time has control and can send. The others follow the events. A game-specific observer turns output into facts about rooms and combat, and a mapper can use those facts independently.

The player pauses the observer at a breakpoint. Telnet negotiation, recording and interactive play continue. When the observer resumes, it carries on from the last event it processed. Anything that could not be saved appears as an explicit gap, so the observer can tell the player that its state is incomplete. Replaying the walk through a dungeon never walks the character through it again.

## Where it stands

The first release and the optional Telnet protocols are built, and the [workplan](archive/first-release/workplan.md) for them is complete.

- **The program:** start, play, watch, send, stop and replay from the command line. See [usage](../docs/usage.md).
- **A small terminal client:** plain `ske` and `ske play`. It is in the same program, but always in a process of its own.
- **A configuration file:** games by name in `config.toml`, so that `ske NAME` starts or joins one, and the window size each is told: fixed, or following the client in control.
- **The client protocol:** JSON over a local Unix socket, for separate programs. See [client protocol](../docs/client-protocol.md).
- **A Telnet bridge:** `ske bridge NAME` lets traditional MUD clients play a running session, at `127.0.0.1` port 7575. Each is a client of the session like any other.
- **Telnet:** ECHO, SUPPRESS-GO-AHEAD, EOR, terminal type with MTTS, window size, which can change during a session, CHARSET and GMCP.
- **Examples:** a practice game, and a room observer that shares no code with the kernel.

The scenario above runs as an automated test against the built program and a local game. The built program has also negotiated with one live game, logged in with a test name and shown a long test page intact. It has since been used for one long session of real play, 25.7 hours with no gaps in the history. The [working note](real-play-findings.md) says what that showed. Marked prompts and GMCP messages from a real game remain untested.

It runs on macOS on this machine only, built with txiki.js 26.11.0.

## What we learned

- **Separate programs work well.** The kernel needs no knowledge of its clients. A suspended one costs nothing but its place in the history.
- **The client protocol is enough for a full client.** The built-in TUI uses nothing else to reach a kernel, and needed no additions to it.
- **History is the center of the design.** Live output, catching up and replay are the same thing read from different positions. This removed the queues and overflow rules first planned for each client.
- **A session is simpler when it ends with its connection.** Reconnecting within one was built, tried and removed.
- **Games differ from the standards and from recordings of themselves.** One live game sent data before it had agreed to an option, and held back its login prompt for about 8 seconds when Skeria did not name the GMCP packages it wants. Neither showed in a recording of the same game made by another client.

## Design lineage

- **Knit and Loupe** supplied the starting problem of sharing a connection and a record of traffic. Skeria follows Knit in what it announces to a game.
- **Atlantis** motivates keeping presentation and scripting replaceable. Its chain of input filters, its terminal type and its choice of character set are the models for Skeria's.
- **Atelier, Plan 9 and Xi** inform the choice of small, independently inspectable programs with explicit messages. Unlike an editor, a MUD keeps sending when no view is attached, so history and lag are part of the contract.

**The kernel stays small.** Core features beyond it, such as the bridge, are `ske` commands that run as separate processes and reach the kernel through its socket. Scripting, mappers and anything game-specific are separate programs.

These are influences. Where they conflict with Skeria's plans, Skeria's are definitive. Compatibility with their code or file formats is not a goal.

## Outside the scope

TLS to the game, privacy handling beyond ECHO, platforms other than macOS, automation inside the kernel, window management and a public network endpoint.

Full compatibility with traditional MUD clients is a non-goal. The Telnet bridge gives them the main view, the game's text and a line to type in, and their mappers and scripts work only as far as they happen to. Skeria is not a transparent proxy: if it ever offers GMCP to a client, it will offer what it makes of the game, not pass the game's messages through, as an agentic coding TUI can operate a Unix shell without being one.

A multiplexer such as rex or Zellij can arrange the panes, and a remote terminal session can give access from elsewhere. The kernel must never require a particular multiplexer, interface library or private network. Anything specific to one game stays out of this repository.
