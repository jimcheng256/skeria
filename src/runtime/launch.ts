import { readPieces, splitLines } from "../split-lines.ts";
import { parseObject } from "../service/messages.ts";
import { withDeadline } from "./deadline.ts";

/*
 * Starting a detached process. The child reports once on its standard output,
 * either that it is ready or why it failed, and never uses it again.
 */

/** Includes connecting to the game, which has its own, shorter limit. */
const startupMilliseconds = 15_000;

/** Arguments after the program name, whether compiled or run as a script. */
export function programArguments(): string[] {
  return tjs.args.slice(tjs.args[1] === "run" ? 3 : 1);
}

/** The command that runs this program again, compiled or as a script. */
function selfCommand(): string[] {
  const [, run, script] = tjs.args;
  return run === "run" && script !== undefined
    ? [tjs.exePath, "run", script]
    : [tjs.exePath];
}

export async function reportStartup(
  report: { readonly ready: object } | { readonly failed: string },
): Promise<void> {
  const writer = tjs.stdout.getWriter();
  await writer.write(new TextEncoder().encode(`${JSON.stringify(report)}\n`));
  writer.releaseLock();
}

/** Run this program again and wait for its report. Throws if it failed. */
export async function launch(
  args: readonly string[],
): Promise<Record<string, unknown>> {
  const child = tjs.spawn([...selfCommand(), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const { stdout } = child;
  if (stdout === null) throw new Error("the process has no output");
  const firstLine = async () => {
    for await (const { bytes } of splitLines(readPieces(stdout)))
      return parseObject(bytes);
    return undefined;
  };
  let report: Record<string, unknown> | undefined;
  try {
    report = await withDeadline(firstLine(), startupMilliseconds, "startup");
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  const ready = report?.["ready"];
  if (typeof ready === "object" && ready !== null)
    return ready as Record<string, unknown>;
  const failed = report?.["failed"];
  throw new Error(
    typeof failed === "string" ? failed : "the process ended without a report",
  );
}
