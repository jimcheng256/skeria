import { withDeadline } from "../src/runtime/deadline.ts";
import {
  setUmask,
  startNewSession,
  tryLockFile,
} from "../src/runtime/darwin.ts";

const startupMilliseconds = 5_000;
const shutdownMilliseconds = 2_000;

type Report =
  | { state: "ready"; pid: number; endpoint: string }
  | { state: "failed"; message: string };

const encoder = new TextEncoder();

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One line on stdout, the only output after which stdout is never used. */
async function report(value: Report): Promise<void> {
  const writer = tjs.stdout.getWriter();
  await writer.write(encoder.encode(`${JSON.stringify(value)}\n`));
  writer.releaseLock();
}

/**
 * Logs go to a file. console.log() blocks the event loop when stdout is a full
 * pipe, and a detached process may have no reader at all.
 */
class LogFile {
  private readonly file: tjs.FileHandle;
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(file: tjs.FileHandle) {
    this.file = file;
  }

  static async open(path: string): Promise<LogFile> {
    return new LogFile(await tjs.open(path, "a", 0o600));
  }

  write(event: string): void {
    const line = `${new Date().toISOString()} ${tjs.pid} ${event}\n`;
    this.tail = this.tail.then(() => this.file.write(encoder.encode(line)));
  }

  async close(): Promise<void> {
    await this.tail;
    await this.file.datasync();
    await this.file.close();
  }
}

async function echo(socket: PipeSocket): Promise<void> {
  const { readable, writable } = await socket.opened;
  await readable.pipeTo(writable);
  await socket.closed;
}

/** Run until SIGTERM or SIGINT, or SIGHUP when not detached. */
export async function serve(dir: string, detached: boolean): Promise<number> {
  try {
    return await run(dir, detached);
  } catch (error) {
    await report({ state: "failed", message: message(error) });
    return 1;
  }
}

async function run(dir: string, detached: boolean): Promise<number> {
  if (detached) startNewSession();
  setUmask(0o077);
  await tjs.makeDir(dir, { recursive: true });

  const lock = tryLockFile(`${dir}/lock`);
  if (lock === undefined) throw new Error(`already running in ${dir}`);

  const log = await LogFile.open(`${dir}/probe.log`);
  const endpoint = `${dir}/endpoint`;
  // Holding the lock proves that any endpoint left here has no owner.
  await tjs.remove(endpoint).catch((error: unknown) => {
    if ((error as tjs.Error).code !== "ENOENT") throw error;
  });

  const stopping = Promise.withResolvers<string>();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    tjs.addSignalListener(signal, () => {
      log.write(`received ${signal}`);
      if (signal !== "SIGHUP" || !detached) stopping.resolve(signal);
    });

  const server = await tjs.listen("pipe", endpoint);
  const connections = (await server.opened).readable.getReader();
  const sockets = new Set<PipeSocket>();
  const accepting = (async () => {
    for (;;) {
      const next = await connections.read();
      if (next.done) return;
      const socket = next.value;
      sockets.add(socket);
      void echo(socket)
        .catch((error: unknown) => {
          log.write(`client failed: ${message(error)}`);
        })
        .finally(() => sockets.delete(socket));
    }
  })();

  log.write(`ready${detached ? " detached" : ""}`);
  await report({ state: "ready", pid: tjs.pid, endpoint });

  await Promise.race([stopping.promise, accepting]);
  connections.releaseLock();
  server.close();
  for (const socket of sockets) socket.close();
  await withDeadline(server.closed, shutdownMilliseconds, "closing endpoint");
  log.write("stopped");
  await log.close();
  lock.release();
  return 0;
}

/** The command that runs this program again, compiled or as a script. */
function selfCommand(): string[] {
  const [, run, script] = tjs.args;
  return run === "run" && script !== undefined
    ? [tjs.exePath, "run", script]
    : [tjs.exePath];
}

async function firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text;
      text += decoder.decode(value, { stream: true });
      const end = text.indexOf("\n");
      if (end !== -1) return text.slice(0, end);
    }
  } finally {
    reader.releaseLock();
  }
}

/** Launch a detached probe and wait until it is ready or has failed. */
export async function start(dir: string): Promise<number> {
  const child = tjs.spawn(
    [...selfCommand(), "serve", "--detached", "--dir", dir],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
  );
  if (child.stdout === null) throw new Error("child has no stdout");
  let line: string;
  try {
    line = await withDeadline(
      firstLine(child.stdout),
      startupMilliseconds,
      "startup",
    );
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  if (line === "") throw new Error("probe exited without reporting");
  const result = JSON.parse(line) as Report;
  if (result.state === "failed") throw new Error(result.message);
  console.log(line);
  return 0;
}

export async function ping(dir: string): Promise<number> {
  const socket = await tjs.connect("pipe", `${dir}/endpoint`);
  const { readable, writable } = await socket.opened;
  const writer = writable.getWriter();
  await writer.write(encoder.encode("ping\n"));
  const reply = await withDeadline(firstLine(readable), 2_000, "reply");
  socket.close();
  await socket.closed;
  console.log(reply);
  return reply === "ping" ? 0 : 1;
}
