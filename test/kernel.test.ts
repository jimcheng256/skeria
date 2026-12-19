import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

/** These tests drive the built program, never the source. */
const skeria = resolve(import.meta.dirname, "../dist/skeria");

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

interface Status {
  pid: number;
  session: string;
  latest: number;
  written: number;
  connection: { name: string };
}

/**
 * A game server and a place for Skeria's files. Every XDG variable points into
 * it, so these tests never touch the user's own files.
 */
async function world(t: TestContext) {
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
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    sockets.push(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const port = `${address.port}`;

  const run = (...args: string[]) =>
    new Promise<Result>((done, fail) => {
      const options = { env, timeout: 20_000, maxBuffer: 1 << 28 };
      execFile(skeria, args, options, (error, stdout, stderr) => {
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
  const start = async (name = "demo") => {
    const ready = JSON.parse(
      await ok("start", name, "127.0.0.1", port, "--json"),
    ) as { pid: number; session: string };
    pids.add(ready.pid);
    return ready;
  };
  /** Wait until the server has a connection, and return the newest. */
  const connection = async (count = 1) => {
    for (let waited = 0; sockets.length < count; waited += 10) {
      assert.ok(waited < 5_000, "the kernel did not connect");
      await sleep(10);
    }
    return sockets.at(-1) as Socket;
  };
  /** Run a command that goes on until it is told to stop. */
  const follow = (...args: string[]) => {
    const child = spawn(skeria, args, {
      env,
      stdio: ["ignore", "pipe", "inherit"],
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
    await rm(root, { recursive: true, force: true });
  });
  return { root, home, env, port, run, ok, start, status, connection, follow };
}

test("a session can be followed, stopped and read again", async (t) => {
  const { root, home, ok, run, start, status, connection, follow } =
    await world(t);
  const { session, pid } = await start();
  const socket = await connection();
  socket.write("Café Square\r\n\u001b[32mNorth\u001b[0m Road\r\nName: ");

  const text = follow("tail", "demo", "--after", "0");
  const json = follow("tail", "demo", "--after", "0", "--json");
  await text.until("North Road\n");
  await json.until('"text":"Name: "');
  assert.match(
    text.output(),
    /^-- connected to 127\.0\.0\.1:\d+\nCafé Square\nNorth Road\n$/,
  );
  for (const line of json.output().trim().split("\n")) JSON.parse(line);

  const found = await status();
  assert.equal(found.pid, pid);
  assert.equal(found.session, session);
  assert.equal(found.latest, 3);
  assert.match(await ok("status", "demo"), /server +127.*connected\n/);
  assert.match(
    await ok("list"),
    new RegExp(`^${session} .* demo  \\(running\\)\n$`),
  );

  assert.equal(await ok("stop", "demo"), 'stopped "demo"\n');
  await text.until("-- the kernel has stopped\n");
  assert.match(
    text.output(),
    /\nName: \n-- disconnected from .*: as requested\n/,
  );
  const gone = await run("status", "demo");
  assert.deepEqual(
    [gone.code, gone.stderr],
    [1, 'skeria: "demo" is not running\n'],
  );
  assert.match(await ok("list"), / demo\n$/);
  assert.match(
    await ok("replay", session),
    /^-- connected .*\nCafé Square\nNorth Road\nName: \n-- disconnected .*\n$/,
  );
  const last = await ok("replay", session, "--after", "4", "--json");
  assert.match(last, /^\{"v":1,"type":"event",.*"seq":5,.*\}\n$/);

  assert.deepEqual(await readdir(home), [], "the home folder is not used");
  assert.deepEqual((await readdir(root)).sort(), [
    "data",
    "home",
    "run",
    "state",
    "tjs",
  ]);
  assert.match(
    await readFile(join(root, "state/skeria/log/demo.log"), "utf8"),
    /ready, session .*\n.*connection open .*\n.*received SIGTERM\n.*connection closed .*\n.* stopped\n$/,
  );
});

test("a suspended client holds up no one and later misses nothing", async (t) => {
  const { start, status, connection, follow } = await world(t);
  const { pid } = await start();
  const socket = await connection();
  const paused = follow("tail", "demo", "--after", "0");
  const other = follow("tail", "demo", "--after", "0");
  await paused.until("connected");
  paused.child.kill("SIGSTOP");
  // More than the 4 MiB that the kernel keeps in memory.
  const total = 60_000;
  for (let from = 1; from <= total; from += 1_000) {
    let batch = "";
    for (let line = from; line < from + 1_000; line++)
      batch += `${line} ${"x".repeat(80)}\r\n`;
    if (!socket.write(batch)) await once(socket, "drain");
  }
  await other.until(`\n${total} x`);
  assert.equal((await status()).latest, total + 1);
  const { stdout } = await new Promise<{ stdout: string }>((done) => {
    execFile("/bin/ps", ["-o", "rss=", "-p", `${pid}`], (_error, text) => {
      done({ stdout: text });
    });
  });
  assert.ok(Number(stdout) < 64 * 1024, `the kernel uses ${stdout.trim()} KB`);
  t.diagnostic(`kernel memory: ${stdout.trim()} KB`);

  paused.child.kill("SIGCONT");
  await paused.until(`\n${total} ${"x".repeat(80)}\n`);
  const lines = paused.output().trimEnd().split("\n").slice(1);
  assert.equal(lines.length, total);
  for (const [index, line] of lines.entries())
    assert.ok(line.startsWith(`${index + 1} `), line);
});

test("serve stays in the foreground and stops on Ctrl-C", async (t) => {
  const { port, connection, follow, run } = await world(t);
  const serving = follow("serve", "demo", "127.0.0.1", port);
  await serving.until("\n");
  assert.equal(
    (JSON.parse(serving.output()) as { ready: { pid: number } }).ready.pid,
    serving.child.pid,
  );
  await connection();
  const ended = once(serving.child, "exit");
  serving.child.kill("SIGINT");
  assert.deepEqual(await ended, [0, null]);
  assert.equal((await run("status", "demo")).code, 1);
});

test("a started kernel survives its terminal and rude clients", async (t) => {
  const { root, start, status, connection } = await world(t);
  const { pid } = await start();
  await connection();
  process.kill(pid, "SIGHUP");
  for (let count = 0; count < 50; count++) {
    const client = createConnection(join(root, "run/skeria/demo.sock"));
    client.on("error", () => undefined);
    client.on("connect", () => client.destroy());
    if (count % 2 === 0) client.destroy();
  }
  await sleep(200);
  assert.equal((await status()).pid, pid);
});

test("a reader that leaves early ends the command quietly", async (t) => {
  const { start, connection, follow } = await world(t);
  await start();
  const socket = await connection();
  const tail = follow("tail", "demo", "--after", "0");
  await tail.until("connected");
  const ended = once(tail.child, "exit");
  tail.child.stdout.destroy();
  socket.write("one line is enough\r\n");
  assert.deepEqual(await ended, [0, null]);
});

test("only one kernel can use a name, and a crash frees it", async (t) => {
  const { run, start, status, connection, ok } = await world(t);
  const first = await start();
  await connection();
  const second = await run("start", "demo", "127.0.0.1", "1");
  assert.deepEqual(
    [second.code, second.stderr],
    [1, 'skeria: "demo" is already running\n'],
  );
  await start("other");
  process.kill(first.pid, "SIGKILL");
  await sleep(100);
  const next = await start();
  assert.notEqual(next.session, first.session);
  assert.equal((await status()).session, next.session);
  assert.equal((await ok("list")).split("\n").length, 4, "three sessions");
});

test("a failed connection is reported and leaves the kernel running", async (t) => {
  const { ok, run, follow } = await world(t);
  assert.equal((await run("start", "demo", "127.0.0.1", "1")).code, 0);
  const tail = follow("tail", "demo");
  await tail.until("-- disconnected from 127.0.0.1:1: could not connect");
  assert.match(await ok("status", "demo"), /closed \(connect-failed\)/);
  await ok("stop", "demo");
});

test("files are private to the user", async (t) => {
  const { root, start, connection, status } = await world(t);
  const { session } = await start();
  await connection();
  while ((await status()).written < 1) await sleep(10);
  for (const path of [
    "run/skeria",
    "run/skeria/demo.sock",
    "run/skeria/demo.lock",
    "state/skeria/log/demo.log",
    `data/skeria/history/${session}`,
    `data/skeria/history/${session}/000000000001.jsonl`,
  ])
    assert.equal((await stat(join(root, path))).mode & 0o077, 0, path);
});

test("the history folder can be chosen", async (t) => {
  const { root, ok } = await world(t);
  const history = join(root, "elsewhere");
  await ok("start", "demo", "127.0.0.1", "1", "--history", history);
  await ok("stop", "demo");
  assert.equal((await readdir(history)).length, 1);
  assert.equal(await ok("list"), "");
  assert.match(await ok("list", "--history", history), / demo\n$/);
});

test("mistakes are explained and change nothing", async (t) => {
  const { root, run } = await world(t);
  const mistakes: [string, RegExp, number][] = [
    ["dance", /unknown command "dance"/, 64],
    ["start demo localhost", /expected NAME HOST PORT/, 64],
    ["start demo localhost 99999", /port must be from 1 to 65535/, 64],
    ["start a/b localhost 4000", /cannot be a name/, 1],
    ["status demo --last 5", /status does not take --last/, 64],
    ["tail demo", /"demo" is not running/, 1],
    ["replay nothing", /no saved session nothing/, 1],
  ];
  for (const [args, wanted, code] of mistakes) {
    const result = await run(...args.split(" "));
    assert.match(result.stderr, wanted);
    assert.equal(result.code, code, args);
  }
  assert.match((await run("help")).stdout, /^Usage: skeria/);
  assert.deepEqual((await readdir(root)).sort(), ["home", "tjs"]);
});

test("a startup failure is reported to the caller", async (t) => {
  const { env } = await world(t);
  const blocked = { ...env, XDG_RUNTIME_DIR: "/dev/null" };
  const result = await new Promise<string>((done) => {
    execFile(
      skeria,
      ["start", "demo", "127.0.0.1", "1"],
      { env: blocked },
      (_error, _stdout, stderr) => {
        done(stderr);
      },
    );
  });
  assert.match(result, /ENOTDIR|EEXIST/);
});
