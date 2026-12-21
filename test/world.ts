import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { greeting } from "./txiki/dialogue.ts";

/** The tests drive the built program, never the source. */
export const ske = resolve(import.meta.dirname, "../dist/ske");

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Status {
  pid: number;
  session: string;
  host: string;
  port: number;
  latest: number;
  written: number;
  connection: { name: string };
  clients: number;
}

/**
 * A game server and a place for Skeria's files. Every XDG variable points into
 * it, so these tests never touch the user's own files.
 */
export async function world(t: Pick<TestContext, "after">, program = ske) {
  // Under /tmp to keep the socket path short.
  const root = await mkdtemp("/tmp/skeria-kernel-");
  const home = join(root, "home");
  await mkdir(home);
  const env = {
    PATH: "/nonexistent",
    HOME: home,
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_RUNTIME_DIR: join(root, "run"),
    XDG_CONFIG_HOME: join(root, "config"),
    // The runtime creates this folder itself.
    TJS_HOME: join(root, "tjs"),
  };
  const sockets: Socket[] = [];
  const greetings = new Map<Socket, Promise<Uint8Array>>();
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    sockets.push(socket);
    const reading = readGreeting(socket);
    reading.catch(() => undefined);
    greetings.set(socket, reading);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const port = `${address.port}`;

  const run = (...args: string[]) =>
    new Promise<Result>((done, fail) => {
      const options = { env, timeout: 20_000, maxBuffer: 1 << 28 };
      execFile(program, args, options, (error, stdout, stderr) => {
        const code = error === null ? 0 : error.code;
        if (typeof code === "number") done({ code, stdout, stderr });
        else fail(error ?? new Error("no exit code"));
      });
    });
  const ok = async (...args: string[]) => {
    const result = await run(...args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout;
  };
  const status = async (name = "demo") =>
    JSON.parse(await ok("status", name, "--json")) as Status;
  const pids = new Set<number>();
  const start = async (name = "demo", gamePort = port) => {
    const ready = JSON.parse(
      await ok("start", name, "127.0.0.1", gamePort, "--json"),
    ) as { pid: number; session: string };
    pids.add(ready.pid);
    return ready;
  };
  /**
   * Wait until the server has a connection, and return the newest. The kernel
   * begins by announcing its options, and that has been read already.
   */
  const connection = async (count = 1) => {
    for (let waited = 0; sockets.length < count; waited += 10) {
      assert.ok(waited < 5_000, "the kernel did not connect");
      await sleep(10);
    }
    const socket = sockets.at(-1) as Socket;
    assert.deepEqual(
      [...((await greetings.get(socket)) ?? [])],
      [...greeting.bytes],
    );
    return socket;
  };
  /** Run a command that goes on until it is told to stop. */
  const follow = (...args: string[]) => {
    const child = spawn(program, args, {
      env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
    });
    t.after(() => child.kill("SIGKILL"));
    return {
      child,
      output: () => output,
      async until(wanted: string) {
        const deadline = Date.now() + 30_000;
        // Look at each part once, because the output can be large.
        for (let seen = 0; !output.includes(wanted, seen);) {
          seen = Math.max(0, output.length - wanted.length);
          const end = output.slice(-500);
          assert.ok(Date.now() < deadline, `no ${wanted} in ${end}`);
          await sleep(10);
        }
      },
    };
  };
  t.after(async () => {
    for (const pid of pids)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has already stopped.
      }
    for (const socket of sockets) socket.destroy();
    server.close();
    // A client may still be leaving, and write its last file.
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  });
  return { root, home, env, port, run, ok, start, status, connection, follow };
}

async function readGreeting(socket: Socket): Promise<Uint8Array> {
  for (;;) {
    const bytes = socket.read(greeting.bytes.length) as Uint8Array | null;
    if (bytes !== null) return bytes;
    await once(socket, "readable");
  }
}

/** Everything the server has received, as text. */
export function collect(socket: Socket) {
  let text = "";
  socket.setEncoding("utf8").on("data", (part: string) => {
    text += part;
  });
  return async (wanted: string) => {
    for (let waited = 0; text !== wanted; waited += 10) {
      assert.ok(waited < 5_000, `received ${JSON.stringify(text)}`);
      await sleep(10);
    }
  };
}
