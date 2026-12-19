import { parseArguments, UsageError, type Options } from "./cli/arguments.ts";
import {
  list,
  replay,
  serve,
  start,
  status,
  stop,
  tail,
  type Context,
} from "./cli/commands.ts";
import { hasCode, messageOf } from "./runtime/errors.ts";
import { programArguments } from "./runtime/launch.ts";
import { locate } from "./runtime/locations.ts";
import { Output } from "./runtime/output.ts";

const usage = `Usage: skeria COMMAND [OPTIONS]

  start NAME HOST PORT   connect to a game in the background
  serve NAME HOST PORT   the same, in the foreground
  stop NAME              disconnect and stop
  status NAME            show the connection, history and clients
  tail NAME              follow the output as it arrives
  list                   list saved sessions
  replay SESSION         print a saved session

Options:
  --json                 one JSON object per line (not for serve or stop)
  --last N               tail: begin N events back (20 if not given)
  --after N              tail, replay: begin after event N
  --history DIR          keep or find history in DIR
`;

interface Command {
  readonly run: (context: Context) => Promise<void>;
  readonly options: readonly (keyof Options)[];
}

const commands = new Map<string, Command>([
  ["start", { run: start, options: ["json", "history"] }],
  ["serve", { run: serve, options: ["history", "detached"] }],
  ["stop", { run: stop, options: [] }],
  ["status", { run: status, options: ["json"] }],
  ["tail", { run: tail, options: ["json", "last", "after"] }],
  ["list", { run: list, options: ["json", "history"] }],
  ["replay", { run: replay, options: ["json", "after", "history"] }],
]);

async function main(): Promise<number> {
  const args = programArguments();
  if (args.length === 0 || args.includes("--help") || args[0] === "help") {
    const output = await Output.open();
    await output.write(usage);
    await output.flush();
    return args.length === 0 ? 64 : 0;
  }
  const { words, options } = parseArguments(args, tjs.cwd);
  const [name = "", ...rest] = words;
  const command = commands.get(name);
  if (command === undefined) throw new UsageError(`unknown command "${name}"`);
  for (const option of Object.keys(options) as (keyof Options)[])
    if (!command.options.includes(option))
      throw new UsageError(`${name} does not take --${option}`);
  const found = locate(tjs.env, tjs.homeDir);
  const output = await Output.open();
  const work = command.run({
    words: rest,
    options,
    locations: { ...found, history: options.history ?? found.history },
    output,
    terminal: tjs.stdout.isTerminal,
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
  console.error(`skeria: ${messageOf(error)}`);
  if (error instanceof UsageError) console.error(`Try "skeria help".`);
  tjs.exit(error instanceof UsageError ? 64 : 1);
}
