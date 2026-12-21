/* eslint no-control-regex: "off" -- These look for escape sequences. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { PretendTerminal } from "./pretend-terminal.ts";
import { collect, ske, world } from "./world.ts";

async function setUp(t: TestContext) {
  const it = await world(t);
  const open = async () => {
    const screen = new PretendTerminal(t, it.root, it.env, [ske]);
    await screen.ready("New session");
    await screen.until(() => !screen.has("looking for them"), "a list");
    return screen;
  };
  /** Fill in the form, from its first field on. */
  const fill = (screen: PretendTerminal, name: string, port = it.port) => {
    screen.type(`${name}\r127.0.0.1\r${port}\r`);
  };
  return { ...it, open, fill };
}

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const about = (pid: number, what: string) =>
  execFileSync("/bin/ps", ["-o", `${what}=`, "-p", `${pid}`])
    .toString()
    .trim();

/** The processes of this test alone. Their arguments have its folder. */
function processes(root: string): string[] {
  const all = execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="]);
  return all
    .toString()
    .split("\n")
    .filter((line) => / (start|serve) /.test(line) && line.includes(root));
}

test("a kernel started here is a process of its own", async (t) => {
  const { open, fill, connection, status, ok } = await setUp(t);
  const screen = await open();
  assert.ok(screen.has("none"));
  fill(screen, "demo");
  await screen.until("in control");
  const game = await connection();
  const received = collect(game);
  const { pid } = await status();
  t.after(() => alive(pid) && process.kill(pid, "SIGKILL"));

  // While the TUI still runs, launchd is already its parent.
  assert.notEqual(pid, screen.pid);
  assert.equal(about(pid, "ppid"), "1");
  assert.equal(about(pid, "pgid"), `${pid}`);
  assert.equal(about(pid, "tty"), "??");

  screen.type("look\r");
  await received("look\r\n");
  screen.hangUp();
  for (let waited = 0; (await status()).clients > 1; waited += 20) {
    assert.ok(waited < 5_000, "the TUI is still there");
    await sleep(20);
  }
  assert.equal((await status()).pid, pid);

  // Join it from the list, kill that TUI outright, and join it once more.
  for (let time = 1; time <= 2; time++) {
    const next = await open();
    await next.until("> demo  127.0.0.1");
    next.type("\r");
    await next.until("in control");
    assert.ok(next.has("> look"), "what was played before");
    process.kill(next.pid, "SIGKILL");
    await next.until(() => next.hasEnded, "end");
  }
  assert.equal((await status()).connection.name, "connected");
  await ok("stop", "demo");
});

test("leaving a session started here returns to the shell", async (t) => {
  const { open, fill, status } = await setUp(t);
  const screen = await open();
  fill(screen, "demo");
  await screen.until("in control");
  const { pid } = await status();
  t.after(() => alive(pid) && process.kill(pid, "SIGKILL"));
  screen.type("\x03");
  assert.deepEqual(await screen.left(), { code: 0, after: "" });
  assert.ok(alive(pid));
});

test("pressing a key once moves one row", async (t) => {
  const { open, start } = await setUp(t);
  for (const name of ["one", "three", "two"]) await start(name);
  const screen = await open();
  await screen.until("> one ");
  screen.press("down");
  await screen.until("> three ");
  screen.press("down");
  await screen.until("> two ");
  screen.press("up");
  await screen.until("> three ");
  screen.press("enter");
  await screen.until("three · in control");
});

test("a failure is shown, and the form can be corrected", async (t) => {
  const { open, fill, port, start, connection, status } = await setUp(t);
  await start("taken");
  (await connection()).resume();
  const closed = createServer().listen(0, "127.0.0.1");
  await once(closed, "listening");
  const address = closed.address();
  assert.ok(typeof address === "object" && address !== null);
  closed.close();

  const screen = await open();
  // Past the one session in the list.
  screen.type("\x1b[B");
  fill(screen, "taken");
  await screen.until('"taken" is already running');
  screen.type("\x1b[A\x1b[A\x15demo");
  screen.type(`\r\r\x15${address.port}\r`);
  await screen.until("no connection to 127.0.0.1");
  screen.type(`\x15${port}\r`);
  await screen.until("in control");
  const { pid } = await status("demo");
  t.after(() => alive(pid) && process.kill(pid, "SIGKILL"));
});

test("leaving and signals restore the terminal", async (t) => {
  const { open } = await setUp(t);
  const screen = await open();
  screen.type("\x03");
  assert.deepEqual(await screen.left(), { code: 0, after: "" });
  const other = await open();
  process.kill(other.pid, "SIGTERM");
  assert.deepEqual(await other.left(), { code: 143, after: "" });
});

/** A port that neither accepts nor refuses a connection. */
async function silentPort(t: TestContext): Promise<string> {
  const code = `const s = require("net").createServer().listen({ port: 0, host: "127.0.0.1", backlog: 1 }, () => console.log(s.address().port));`;
  const child = spawn(process.execPath, ["-e", code]);
  t.after(() => child.kill("SIGKILL"));
  const [port] = (await once(child.stdout, "data")) as [Buffer];
  child.kill("SIGSTOP");
  // The system still accepts a few by itself.
  for (let count = 0; count < 8; count++) {
    const socket = createConnection(Number(port), "127.0.0.1");
    socket.on("error", () => undefined);
    t.after(() => socket.destroy());
  }
  await sleep(200);
  return port.toString().trim();
}

test("cancelling while connecting leaves nothing behind", async (t) => {
  const { open, fill, root, env } = await setUp(t);
  const port = await silentPort(t);
  const gone = async () => {
    for (let waited = 0; processes(root).length > 0; waited += 20) {
      assert.ok(waited < 5_000, processes(root).join("\n"));
      await sleep(20);
    }
  };
  const screen = await open();
  fill(screen, "demo", port);
  await screen.until("ctrl+c cancels");
  await screen.until(() => processes(root).length === 2, "two processes");
  screen.type("\x03");
  await screen.until("cancelled");
  assert.deepEqual(processes(root), []);

  // The lock is free, so the same name works again. This time, the window is
  // closed instead.
  screen.type("\r");
  await screen.until(() => processes(root).length === 2, "two processes");
  assert.equal(screen.has("already running"), false);
  screen.hangUp();
  await gone();

  // Ctrl-C does the same for "ske start" by itself.
  const child = spawn(ske, ["start", "demo", "127.0.0.1", port], {
    env,
    stdio: "ignore",
  });
  for (let waited = 0; processes(root).length < 1; waited += 20) {
    assert.ok(waited < 5_000);
    await sleep(20);
  }
  child.kill("SIGINT");
  assert.deepEqual(await once(child, "exit"), [1, null]);
  await gone();
});

test("without a terminal, ske alone explains itself", async (t) => {
  const { run } = await setUp(t);
  const { code, stdout } = await run();
  assert.equal(code, 64);
  assert.match(stdout, /^Usage: ske \[COMMAND\]/);
});

/** Write the configuration file of this world. */
async function configure(root: string, text: string) {
  const folder = join(root, "config", "skeria");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "config.toml"), text);
}

test("a game in the file is offered, starts with enter, and is then a session", async (t) => {
  const it = await setUp(t);
  await configure(
    it.root,
    `[games.mud]\nhost = "127.0.0.1"\nport = ${it.port}\n`,
  );
  const screen = await it.open();
  assert.ok(screen.has("Games"));
  // Without sessions, the game is the first choice.
  await screen.until(`> mud  127.0.0.1:${it.port}`);
  screen.type("\r");
  await screen.until("in control");
  await it.connection();
  const { pid } = await it.status("mud");
  t.after(() => alive(pid) && process.kill(pid, "SIGKILL"));
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);

  const again = await it.open();
  await again.until(`mud  127.0.0.1:${it.port}  connected`);
  assert.equal(again.has("Games"), false, "a running game is a session");
  again.type("\x03");
  assert.equal((await again.left()).code, 0);
});

test("a file that cannot be read is shown, and the form still works", async (t) => {
  const it = await setUp(t);
  await configure(it.root, "[games.mud]\nport = = 1\n");
  const screen = await it.open();
  await screen.until(/* the place of the mistake */ "line 2, column");
  it.fill(screen, "demo");
  await screen.until("in control");
  const { pid } = await it.status();
  t.after(() => alive(pid) && process.kill(pid, "SIGKILL"));
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});
