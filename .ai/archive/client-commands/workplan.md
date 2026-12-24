# Workplan for client commands and the slash menu

**Status:** Complete, 2026-12-23. The user approved it for merging. Based on `ec3b7e6`, and merged onto `main` by fast-forward.

| Commit | Change |
| --- | --- |
| `cf18846` | Increment 1, offers and calls |
| `fb3b8b3`, `f122569` | Increment 2, the menu |
| `7f903e8` | Increment 3, completion of arguments |
| `df32e75` | Tab accepts a suggestion while the input is empty |

## Goal

A client can offer commands to the other clients of its session, and the TUI lists and calls them as slash commands. A mapper could offer `/route`, for example, so that a player needs no second terminal to ask it for one. Panes and headless clients come later in the same way.

The list of commands is live shared state that belongs to a connected client and goes when it leaves. It is the start of the blackboard in atelier's notes. General keys come when a client needs them.

Decided by the user: only command lists are shared for now, calls and their results are saved in the history, and completing arguments is the last increment.

## Design

### Protocol (Skeria, version stays 1)

| Request | Purpose |
| --- | --- |
| `offer-commands` with `commands` | Replaces this client's whole list. An empty one withdraws it. Leaving does, too |
| `subscribe` with `commands: true` | After `live`, and on each change, a `commands` message with every client's list |
| `call` with `to`, `command`, `arguments`, optional `timeoutMs` | Answered by `called` with `call`, the `seq` of its event |
| `reply` with `call`, `outcome` (`done` or `failed`), `text`, optional `data` | From the provider. Ends the call |
| `progress` with `call`, `text` | From the provider. Live only, and only the latest is kept for a slow caller |
| `cancel` with `call` | From the caller |

- **A command** has a `name` (`[a-z][a-z0-9-]*`), a one-line `description`, `parameters` and a `mode`. A parameter has a `name`, `description`, `type` (`string`, `number`, `boolean` or a list of choices), and whether it is `required` or takes the `rest` of the line.
- **Synchronous and asynchronous share one path.** `mode: "quick"` has a deadline of 30 s by default. `mode: "task"` has none, reports progress and runs until it ends or is cancelled.
- **The kernel only routes.** It checks shapes, sizes, that the named client offers the command, and limits (32 commands per client, 8 KiB per call or reply, 16 open calls per client). The provider checks what the arguments mean.
- **Every call ends exactly once:** `done`, `failed`, `cancelled`, `timed-out` or `provider-left`. The caller gets `call-ended`. A late reply gets an error. Nothing is retried or sent to another provider.
- **If the caller leaves,** its open calls are cancelled and the provider is told.
- **No grant is needed,** since calling sends nothing to the game. A provider that wants to send needs control like any client.

### History

New event kinds `call` and `call-ended`, with the client, command, arguments, outcome, `text` and `data`. Offers, progress and completions are not saved.

A provider hears that a call was cancelled or ran out of time by `call-stopped`. A client that leaves 256 such notices unread is disconnected.

**Providers get calls as their own message type, never by subscribing to events.** So replaying history can never run a command.

### The TUI

- **`/` as the first character** opens the menu: name, parameters, description, and which client provides it. Escape closes it.
- **Enter in the menu** submits at once in Pi TUI. If a required parameter is missing, the TUI puts the command back in the input and shows the hint instead of calling.
- **Unknown commands are never sent to the game.** The text stays in the input with a notice. `\/text` sends `/text` to the game.
- **Slash commands work without control.** `#pressed` lets Enter through for them.
- **Not in hidden input,** nor in text of several lines, which goes to the game as now.
- **Built-in:** `/help`, `/control`, `/cancel`, `/reconnect`, `/quit`. `/cancel` was added because a task could otherwise only be stopped by leaving. They win over a provider's command of that name. If two clients offer the same name, the menu lists `/route@7` and `/route@9`, and the bare name asks which.
- **An outdated menu changes nothing.** Text can arrive faster than the menu follows, so a completion for other text than what is typed is ignored.
- **Results** appear dimmed in the transcript, like other notices, and are not sent anywhere.
- `ske play --plain`, `ske send` and the Telnet bridge stay as they are.

## Increments

Each ends with all checks and the user's review before committing.

1. **Offers and calls.** Built. Routing is in `src/service/calls.ts` and the checks of offers in `src/service/commands.ts`.
   - `src/service/messages.ts` (requests, messages, error codes, event kinds), `client.ts` and `server.ts` (routing, deadlines through `Clock`, limits, cleanup in `leave()`), `src/session/event.ts` and `journal.ts` (the new kinds and their size).
   - Every exhaustive switch over kinds, such as `src/cli/render.ts` and `test/txiki/test-session.ts`.
   - `examples/command-client.ts`, a game-agnostic provider and caller. `docs/client-protocol.md`.
2. **The menu.** Built.
   - A new `src/tui/slash-commands.ts`: parsing, and a small `AutocompleteProvider`. Pi TUI's `CombinedAutocompleteProvider` is not used, because it imports `child_process` and `fs` to complete file names; its `fuzzy.js` has no imports and can be reused.
   - `session-screen.ts` (`onSubmit`, `#pressed`, subscription, results) and `styles.ts`, whose list does not mark the selected row yet. `docs/usage.md`.
3. **Completion of arguments.** Built, in `src/service/completions.ts` and the menu. A live-only `complete` request to the provider, with a limit of 300 ms and only the latest one open. A parameter says that it `completes`, so that nobody is asked in vain. Enter runs the selected choice, and Tab only fills it in.

**Left for later:** general keys on the blackboard, `ske call` on the command line, an MCP adapter, and slash commands in plain play and the bridge.

## Verification

- **Kernel** (`test/txiki/test-service.ts`): offering, replacing and withdrawing; changes reaching watchers; each of the five ways a call ends, once each; provider or caller leaving mid-call; late and foreign replies; limits; a slow reader; replay and history show calls but deliver none to a provider.
- **TUI** (`test/tui.test.ts` with `PretendTerminal`): the menu opens, filters and closes; missing arguments; unknown commands and `\/` against a pretend game that records what it receives; calling without control; hidden input; same name twice; a provider leaving while the menu is open.
