import { runChecks } from "./checks.ts";
import { ping, serve, start } from "./daemon.ts";

const usage = `usage: skeria-probe checks
       skeria-probe serve --dir DIR    run in the foreground
       skeria-probe start --dir DIR    run detached, return once ready
       skeria-probe ping --dir DIR     echo one line through a running probe
       skeria-probe flood              fill stdout and report event loop stalls`;

/** Arguments after the program name, whether compiled or run as a script. */
function userArguments(): string[] {
  return tjs.args.slice(tjs.args[1] === "run" ? 3 : 1);
}

function directory(args: readonly string[]): string {
  const value = args[args.indexOf("--dir") + 1];
  if (!args.includes("--dir") || value === undefined) throw new Error(usage);
  return value.startsWith("/") ? value : `${tjs.cwd}/${value}`;
}

/**
 * Write more than a pipe holds and measure how long the event loop stopped.
 * The result goes to stderr, because the caller leaves stdout unread.
 */
function flood(): void {
  const started = performance.now();
  for (let line = 0; line < 40; line++) console.log("x".repeat(8191));
  console.error(JSON.stringify({ stalledMs: performance.now() - started }));
}

async function main(): Promise<number> {
  const [command, ...rest] = userArguments();
  switch (command) {
    case "checks":
      return await runChecks();
    case "serve":
      return await serve(directory(rest), rest.includes("--detached"));
    case "start":
      return await start(directory(rest));
    case "ping":
      return await ping(directory(rest));
    case "flood":
      flood();
      return 0;
    default:
      console.error(usage);
      return 64;
  }
}

try {
  tjs.exit(await main());
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  tjs.exit(1);
}
