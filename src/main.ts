import { parseArguments, UsageError, type Options } from "./cli/arguments.ts";
import {
  bridge,
  disconnect,
  home,
  inspect,
  NoSuchSession,
  list,
  play,
  prune,
  remove,
  replay,
  send,
  serve,
  shutdown,
  start,
  status,
  stop,
  tail,
  type Context,
} from "./cli/commands.ts";
import { type CommandName } from "./cli/command-names.ts";
import { isValidName } from "./kernel/endpoint.ts";
import { canFillScreen } from "./cli/full-screen.ts";
import { Interrupted } from "./cli/interrupted.ts";
import { hasCode, messageOf } from "./runtime/errors.ts";
import { programArguments } from "./runtime/launch.ts";
import { locate } from "./runtime/locations.ts";
import { Output } from "./runtime/output.ts";

/** Filled in by scripts/build.sh. */
declare const BUILD_VERSION: string;

const usage = `Usage: ske [COMMAND] [OPTIONS]

Without a command, choose a session to play or start one. "ske NAME" is
"ske play NAME", if NAME is not a command.

  start NAME [HOST PORT] connect to a game in the background. Without a
                         host and port, NAME is a game in config.toml
  serve NAME HOST PORT   the same, in the foreground
  stop NAME              disconnect and stop
  shutdown               stop every session, if none is connected
  status NAME            show the connection, history and clients
  play NAME              follow the output and send what you type. If NAME
                         is not running, start the game of that name
  send NAME TEXT         send one command
  disconnect NAME        disconnect from the game, which ends the session
  tail NAME              follow the output as it arrives
  bridge NAME            let MUD clients play NAME over Telnet, at
                         127.0.0.1 port 7575
  list                   list current sessions, or with --all, saved ones
  replay SESSION         print a saved session
  inspect SESSION        summarize saved history, storage and lines
  remove SESSION...      delete saved sessions for good
  prune                  list old sessions, or with --delete, delete them
  version                show the version and the commit it was built from

SESSION is an ID from list --all. The full ID works, too.

Options:
  --json                 one JSON object per line (start, status, tail, list, replay)
                         inspect: one versioned JSON report
  --all                  list: every saved session
  --force                shutdown: stop connected sessions, too
  --older-than AGE       prune: sessions that started longer ago, such as 90d
  --keep SIZE            prune: the oldest, until the rest fit in SIZE, such as 1G
  --delete               prune: delete what would otherwise only be listed
  --take                 play, send: take control from another client.
                         bridge: each MUD client takes control
  --plain                play: line by line, without taking over the screen
  --last N               tail, play, bridge: begin N events back
  --after N              tail, replay: begin after event N
  --history DIR          keep or find history in DIR
  --size COLSxROWS       start, serve: the window size to tell the game,
                         such as 100x24, instead of the one in config.toml
  --follow               start, serve: let the client in control lend its
                         window size, with --size or the preset as fallback
`;

async function version({ words, output }: Context): Promise<void> {
  if (words.length > 0) throw new UsageError("version takes no arguments");
  await output.write(`${BUILD_VERSION}\n`);
}

interface Command {
  readonly run: (context: Context) => Promise<void>;
  readonly options: readonly (keyof Options)[];
}

const commands: Readonly<Record<CommandName, Command>> = {
  start: {
    run: start,
    options: ["json", "history", "detached", "size", "follow"],
  },
  serve: { run: serve, options: ["history", "detached", "size", "follow"] },
  stop: { run: stop, options: [] },
  shutdown: { run: shutdown, options: ["force"] },
  status: { run: status, options: ["json"] },
  play: { run: play, options: ["last", "take", "plain"] },
  send: { run: send, options: ["take"] },
  disconnect: { run: disconnect, options: [] },
  version: { run: version, options: [] },
  tail: { run: tail, options: ["json", "last", "after"] },
  bridge: { run: bridge, options: ["take", "last"] },
  list: { run: list, options: ["all", "json", "history"] },
  remove: { run: remove, options: ["history"] },
  prune: { run: prune, options: ["older-than", "keep", "delete", "history"] },
  inspect: { run: inspect, options: ["json", "history"] },
  replay: { run: replay, options: ["json", "after", "history"] },
};

/** What "ske" does by itself in a terminal. */
const homeCommand: Command = { run: home, options: [] };

async function main(): Promise<number> {
  const args = programArguments();
  const fillsScreen = canFillScreen({
    input: tjs.stdin.isTerminal,
    output: tjs.stdout.isTerminal,
    term: tjs.env["TERM"],
  });
  const isHome = args.length === 0 && fillsScreen;
  if (
    (args.length === 0 && !isHome) ||
    args.includes("--help") ||
    args[0] === "help"
  ) {
    const output = await Output.open();
    await output.write(usage);
    await output.flush();
    return args.length === 0 ? 64 : 0;
  }
  const { words, options } = parseArguments(args, tjs.cwd);
  const [name = "", ...rest] = words;
  const isCommand = Object.hasOwn(commands, name);
  // "ske NAME" plays a session or a game. Commands come first.
  const isShortcut = !isHome && !isCommand && isValidName(name);
  const command = isHome
    ? homeCommand
    : isCommand
      ? commands[name as CommandName]
      : isShortcut
        ? commands.play
        : undefined;
  if (command === undefined) throw new UsageError(`unknown command "${name}"`);
  for (const option of Object.keys(options) as (keyof Options)[])
    if (!command.options.includes(option))
      throw new UsageError(
        `${isShortcut ? "play" : name} does not take --${option}`,
      );
  const found = locate(tjs.env, tjs.homeDir);
  const output = await Output.open();
  const run = async (context: Context) => {
    try {
      await command.run(context);
    } catch (error) {
      if (isShortcut && error instanceof NoSuchSession)
        throw new UsageError(
          `"${name}" is not a command, a running session or a game in ${error.path}`,
        );
      throw error;
    }
  };
  const work = run({
    words: isShortcut ? words : rest,
    options,
    locations: { ...found, history: options.history ?? found.history },
    output,
    terminal: tjs.stdout.isTerminal,
    canFillScreen: fillsScreen,
    color: tjs.stdout.isTerminal && !tjs.env["NO_COLOR"],
  });
  await Promise.race([work, output.failed]);
  await output.flush();
  return 0;
}

try {
  tjs.exit(await main());
} catch (error) {
  // The reader of a pipe, such as head, has seen enough.
  if (hasCode(error, "EPIPE")) tjs.exit(0);
  if (error instanceof Interrupted) tjs.exit(error.exitCode);
  console.error(`ske: ${messageOf(error)}`);
  if (error instanceof UsageError) console.error(`Try "ske help".`);
  tjs.exit(error instanceof UsageError ? 64 : 1);
}
