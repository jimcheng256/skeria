import { runChecks } from "./checks.ts";

const usage = `usage: skeria-probe checks             run the runtime checks
       skeria-probe flood              fill stdout and report event loop stalls`;

/** Arguments after the program name, whether compiled or run as a script. */
function userArguments(): string[] {
  return tjs.args.slice(tjs.args[1] === "run" ? 3 : 1);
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
  const [command] = userArguments();
  switch (command) {
    case "checks":
      return await runChecks();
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
