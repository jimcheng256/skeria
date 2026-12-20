import { readPieces, splitLines } from "../split-lines.ts";
import { parseObject } from "../service/messages.ts";
import { withDeadline } from "./deadline.ts";

/*
 * Starting a detached process. The child reports once on its standard output,
 * either that it is ready or why it failed, and never uses it again.
 */

/** Includes connecting to the game, which has its own, shorter limit. */
const startupMilliseconds = 15_000;

/** How long a process may take to clean up before it is killed. */
const stopMilliseconds = 2_000;

/** Added to both for a relay, so that the limits of what it launches come first. */
const relayMilliseconds = 3_000;

/** The user changed their mind. */
export class Cancelled extends Error {
  override name = "Cancelled";

  constructor() {
    super("cancelled");
  }
}

/** A started process failed, perhaps with a code that a program can check. */
export class StartFailed extends Error {
  override name = "StartFailed";
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** Another kernel holds the name, so no new session was started. */
export const nameHeldCode = "name-held";

export interface LaunchOptions {
  /** Stop the process, unless it has reported. */
  readonly signal?: AbortSignal;
  /**
   * The process launches another one, passes on its report and ends. What it
   * reports is true even if it was told to stop.
   */
  readonly isRelay?: boolean;
}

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
  report:
    | { readonly ready: object }
    | { readonly failed: string; readonly code?: string | undefined },
): Promise<void> {
  const writer = tjs.stdout.getWriter();
  await writer.write(new TextEncoder().encode(`${JSON.stringify(report)}\n`));
  writer.releaseLock();
}

/**
 * Run this program again and wait for its report. Throws if it failed or was
 * cancelled, and then it is no longer running.
 */
export async function launch(
  args: readonly string[],
  { signal, isRelay = false }: LaunchOptions = {},
): Promise<Record<string, unknown>> {
  if (signal?.aborted) throw new Cancelled();
  const child = tjs.spawn([...selfCommand(), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const { stdout } = child;
  if (stdout === null) throw new Error("the process has no output");
  const extra = isRelay ? relayMilliseconds : 0;
  const reading = (async () => {
    for await (const { bytes } of splitLines(readPieces(stdout)))
      return parseObject(bytes);
    return undefined;
  })();
  const cancelled = Promise.withResolvers<never>();
  cancelled.promise.catch(() => undefined);
  const cancel = () => {
    cancelled.reject(new Cancelled());
  };
  signal?.addEventListener("abort", cancel);
  let report: Record<string, unknown> | undefined;
  try {
    report = await Promise.race([
      withDeadline(reading, startupMilliseconds + extra, "startup"),
      cancelled.promise,
    ]);
  } catch (error) {
    await stop(child, stopMilliseconds + extra);
    // It may have finished just before.
    report = isRelay ? await reading.catch(() => undefined) : undefined;
    if (report?.["ready"] === undefined) throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
  const ready = report?.["ready"];
  if (typeof ready === "object" && ready !== null)
    return ready as Record<string, unknown>;
  const failed = report?.["failed"];
  const code = report?.["code"];
  throw new StartFailed(
    typeof failed === "string" ? failed : "the process ended without a report",
    typeof code === "string" ? code : undefined,
  );
}

/** Let a process clean up, and kill it if that takes too long. */
async function stop(child: tjs.Process, milliseconds: number): Promise<void> {
  const ended = child.wait();
  child.kill("SIGTERM");
  try {
    await withDeadline(ended, milliseconds, "stopping");
  } catch {
    child.kill("SIGKILL");
    await ended;
  }
}
