import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

/** These tests drive the built program, never the source. */
const ske = resolve(import.meta.dirname, "../dist/ske");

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
      execFile(ske, args, options, (error, stdout, stderr) => {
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
    const child = spawn(ske, args, {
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
    new RegExp(`^${session} .* demo {2}127\\.0\\.0\\.1:\\d+ {2}connected\n$`),
  );

  assert.equal(await ok("stop", "demo"), 'stopped "demo"\n');
  await text.until("-- the session has ended\n");
  assert.match(
    text.output(),
    /\nName: \n-- disconnected from .*: as requested\n/,
  );
  const gone = await run("status", "demo");
  assert.deepEqual(
    [gone.code, gone.stderr],
    [1, 'ske: "demo" is not running\n'],
  );
  assert.equal(await ok("list"), "no current sessions\n");
  assert.match(await ok("list", "--all"), / demo\n$/);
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

/** Everything the server has received, as text. */
function collect(socket: Socket) {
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

test("commands can be sent by hand and by scripts", async (t) => {
  const { start, connection, follow, ok, run } = await world(t);
  await start();
  const socket = await connection();
  const received = collect(socket);
  await ok("send", "demo", "look");
  await ok("send", "demo", "--", "--odd  one");
  await received("look\r\n--odd  one\r\n");

  const player = follow("play", "demo");
  await player.until("-- connected");
  player.child.stdin.write("north\nsouth\n");
  await received("look\r\n--odd  one\r\nnorth\r\nsouth\r\n");
  const held = await run("send", "demo", "x");
  assert.deepEqual(
    [held.code, held.stderr],
    [1, "ske: another client has control. Use --take to take it\n"],
  );
  assert.match(await ok("status", "demo"), /one of them in control/);

  // Suspended, the player cannot cooperate, and need not.
  player.child.kill("SIGSTOP");
  await ok("send", "demo", "stop", "--take");
  player.child.kill("SIGCONT");
  await player.until("-- another client took control\n");
  player.child.stdin.write("west\n");
  await player.until("-- not sent: you do not have control\n");
  await received("look\r\n--odd  one\r\nnorth\r\nsouth\r\nstop\r\n");
  assert.doesNotMatch(player.output(), /> north/, "its own are not repeated");
  assert.match(player.output(), /> stop\n/);
});

test("play sends all of its input, in order, before it ends", async (t) => {
  const { start, connection, follow, ok } = await world(t);
  await start();
  const received = collect(await connection());
  const { child } = follow("play", "demo");
  const ended = once(child, "exit");
  const lines = Array.from({ length: 3_000 }, (_, index) => `step ${index}`);
  // In parts, so that some arrive while earlier ones are being sent.
  for (let at = 0; at < lines.length; at += 100) {
    child.stdin.write(`${lines.slice(at, at + 100).join("\n")}\n`);
    await sleep(1);
  }
  child.stdin.end("the end");
  lines.push("the end");
  assert.deepEqual(await ended, [0, null]);
  await received(lines.map((line) => `${line}\r\n`).join(""));
  assert.doesNotMatch(await ok("status", "demo"), /in control/);
});

test("a session ends with its connection, and is saved", async (t) => {
  const { start, connection, follow, ok, run } = await world(t);
  const { pid, session } = await start();
  const socket = await connection();
  const player = follow("play", "demo");
  await player.until("-- connected");
  const exited = once(player.child, "exit");
  socket.end("Goodbye.\r\nCome ba");
  assert.deepEqual(await exited, [0, null]);
  assert.match(
    player.output(),
    /Goodbye\.\nCome ba\n-- disconnected .*: closed by the server\n-- the session has ended\n$/,
  );
  for (let waited = 0; ; waited += 10) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    assert.ok(waited < 5_000, "the process goes on");
    await sleep(10);
  }
  assert.equal(await ok("list"), "no current sessions\n");
  assert.equal(await ok("list", "--json"), "");
  assert.match(
    await ok("list", "--all"),
    new RegExp(`^${session} .* demo\\n$`),
  );
  assert.match(
    await ok("replay", session),
    /\nGoodbye\.\nCome ba\n-- disconnected .*\n$/,
  );

  const next = await start();
  assert.notEqual(next.session, session);
  (await connection(2)).resume();
  assert.match(
    await ok("disconnect", "demo"),
    /^-- disconnected .*: as requested\n-- the session has ended\n$/,
  );
  assert.match((await run("status", "demo")).stderr, /is not running/);
});

test("only one kernel can use a name, and a crash frees it", async (t) => {
  const { run, start, status, connection, ok } = await world(t);
  const first = await start();
  await connection();
  const second = await run("start", "demo", "127.0.0.1", "1");
  assert.deepEqual(
    [second.code, second.stderr],
    [
      1,
      'ske: "demo" is already running, so no new session was started. Join it with "ske play demo", or choose another name\n',
    ],
  );
  // The running session is untouched, and nothing was added to the history.
  assert.equal((await status()).session, first.session);
  assert.equal((await ok("list", "--all")).split("\n").length, 2);
  assert.equal((await run("serve", "demo", "127.0.0.1", "1")).code, 1);
  await start("other");
  process.kill(first.pid, "SIGKILL");
  await sleep(100);
  const next = await start();
  assert.notEqual(next.session, first.session);
  assert.equal((await status()).session, next.session);
  assert.equal(
    (await ok("list", "--all")).split("\n").length,
    4,
    "three sessions",
  );
});

test("a failed connection is reported and leaves nothing running", async (t) => {
  const { ok, run } = await world(t);
  for (const command of ["start", "serve"]) {
    const { code, stderr } = await run(command, "demo", "127.0.0.1", "1");
    assert.equal(code, 1);
    assert.match(
      stderr,
      /^ske: no connection to 127\.0\.0\.1:1: could not connect: .*\n$/,
    );
  }
  assert.equal(await ok("shutdown"), "nothing is running\n");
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
  const { root, ok, run, port } = await world(t);
  const history = join(root, "elsewhere");
  await ok("start", "demo", "127.0.0.1", port, "--history", history);
  await ok("stop", "demo");
  assert.equal((await readdir(history)).length, 1);
  assert.equal(await ok("list", "--all"), "");
  assert.match(await ok("list", "--all", "--history", history), / demo\n$/);
  assert.equal((await run("list", "--history", history)).code, 64);
});

test("shutdown spares connected sessions unless it is forced", async (t) => {
  const { start, connection, follow, ok, run } = await world(t);
  assert.equal(await ok("shutdown"), "nothing is running\n");
  await start("one");
  const game = await connection();
  const ended = once(game, "close");
  game.resume();
  await start("two");
  (await connection(2)).resume();
  const player = follow("play", "one");
  const watcher = follow("tail", "one", "--json");
  await player.until("-- connected");
  await watcher.until('"live"');

  const refused = await run("shutdown");
  assert.equal(refused.code, 1);
  assert.match(
    refused.stderr,
    /^ske: not shutting down, .*:\n {2}one {2}127\.0\.0\.1:\d+ {2}connected, 2 clients\n {2}two {2}.* 0 clients\nUse --force .*\n$/,
  );
  await ok("status", "one");
  await ok("status", "two");

  const exits = [once(player.child, "exit"), once(watcher.child, "exit")];
  const stopped = await ok("shutdown", "--force");
  assert.deepEqual(stopped.trim().split("\n").sort(), [
    'stopped "one"',
    'stopped "two"',
  ]);
  for (const exit of exits) assert.deepEqual(await exit, [0, null]);
  await ended;
  assert.match(
    player.output(),
    /-- disconnected .*: as requested\n-- the session has ended\n$/,
  );
  assert.match(watcher.output(), /"type":"bye"\}\n$/);
  assert.equal(await ok("shutdown"), "nothing is running\n");
});

test("a process without a connection does not count as running", async (t) => {
  const { root, start, connection, ok } = await world(t);
  const { session } = await start();
  (await connection()).resume();
  await ok("stop", "demo");
  // Stand in for a kernel that is still there after its connection closed.
  const say = (message: object) => `${JSON.stringify({ v: 1, ...message })}\n`;
  let state = "closed";
  const kernel = createServer((client) => {
    client.on("error", () => undefined);
    client.write(say({ type: "hello", session, name: "demo", latest: 1 }));
    client.on("data", () => {
      const connection = { name: state };
      client.write(
        say({ type: "status", id: "status", status: { session, connection } }),
      );
    });
  });
  kernel.listen(join(root, "run/skeria/demo.sock"));
  await once(kernel, "listening");
  t.after(() => kernel.close());
  assert.match(await ok("list", "--all"), / demo\n$/);
  assert.match(await ok("list", "--all", "--json"), /"running":false\}\n$/);
  assert.equal(await ok("list"), "no current sessions\n");
  state = "connected";
  assert.match(await ok("list", "--all"), / demo {2}\(running\)\n$/);
});

test("a crashed kernel does not count as running", async (t) => {
  const { start, ok } = await world(t);
  const { pid } = await start();
  process.kill(pid, "SIGKILL");
  await sleep(100);
  assert.equal(await ok("shutdown"), "nothing is running\n");
  assert.equal(await ok("list"), "no current sessions\n");
});

test("shutdown reports a session that does not answer", async (t) => {
  const { start, connection, ok, run } = await world(t);
  const { pid } = await start();
  await connection();
  process.kill(pid, "SIGSTOP");
  for (const args of [["shutdown"], ["shutdown", "--force"]]) {
    const { code, stderr } = await run(...args);
    assert.equal(code, 1);
    assert.match(stderr, /\n {2}demo {2}no status: /);
  }
  assert.match(await ok("list"), /^demo {2}no status: /, "not hidden");
  process.kill(pid, 0);
});

test("version is one line", async (t) => {
  const { run } = await world(t);
  const { code, stdout } = await run("version");
  assert.equal(code, 0);
  const file = resolve(import.meta.dirname, "../package.json");
  const { version } = JSON.parse(await readFile(file, "utf8")) as {
    version: string;
  };
  const [found, commit] = stdout.split(" ");
  assert.equal(found, version);
  assert.match(commit ?? "", /^\(([0-9a-f]{7,}(-dirty)?|unknown)\)\n$/);
});

test("the program is installed only when none is running", async (t) => {
  const { root, env } = await world(t);
  const script = resolve(import.meta.dirname, "../scripts/install.sh");
  // Stands in for the real one, which would see the user's own sessions.
  const tools = join(root, "tools");
  await mkdir(tools);
  const pretend = (body: string) =>
    writeFile(join(tools, "pgrep"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const install = (...args: string[]) =>
    new Promise<Result>((done) => {
      const options = {
        env: { ...env, PATH: `${tools}:/usr/bin:/bin`, INIT_CWD: root },
      };
      execFile(
        "/bin/sh",
        [script, ...args],
        options,
        (error, stdout, stderr) => {
          done({
            code: error === null ? 0 : Number(error.code),
            stdout,
            stderr,
          });
        },
      );
    });
  const target = join(root, "home/.local/bin/ske");

  await pretend(`echo ${process.pid}`);
  const refused = await install();
  assert.equal(refused.code, 1);
  assert.match(
    refused.stderr,
    new RegExp(`^install: ske is running, .*:\\n +${process.pid} .*node`),
  );
  await pretend("exit 3");
  assert.match((await install()).stderr, /cannot tell/);
  await assert.rejects(stat(target));

  await pretend("exit 1");
  assert.match(
    (await install()).stdout,
    /^installed .*ske, version .*\nAdd .* PATH/,
  );
  const { ino, mode } = await stat(target);
  assert.equal(mode & 0o777, 0o755);
  assert.equal((await install()).code, 0);
  assert.notEqual((await stat(target)).ino, ino, "a new file");
  assert.equal((await install("a folder")).code, 0);
  assert.deepEqual(await readdir(join(root, "a folder")), ["ske"]);

  await pretend(`echo ${process.pid}; echo ${process.ppid}`);
  const { ino: before } = await stat(target);
  assert.equal((await install()).code, 1);
  assert.equal((await stat(target)).ino, before, "left alone");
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
  assert.match((await run("help")).stdout, /^Usage: ske /);
  assert.deepEqual((await readdir(root)).sort(), ["home", "tjs"]);
});

test("a startup failure is reported to the caller", async (t) => {
  const { env } = await world(t);
  const blocked = { ...env, XDG_RUNTIME_DIR: "/dev/null" };
  const result = await new Promise<string>((done) => {
    execFile(
      ske,
      ["start", "demo", "127.0.0.1", "1"],
      { env: blocked },
      (_error, _stdout, stderr) => {
        done(stderr);
      },
    );
  });
  assert.match(result, /ENOTDIR|EEXIST/);
});
