/* Playing a game by its name, which starts it if it is not running. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { processes, standaloneGame } from "./fixtures.ts";
import { PretendTerminal } from "./pretend-terminal.ts";
import { ske, world } from "./world.ts";

const reconnectKey = "\x12";

/** A world whose configuration file says what `text` returns. */
async function setUp(t: TestContext, text: (port: string) => string) {
  const it = await world(t);
  const folder = join(it.root, "config", "skeria");
  await mkdir(folder, { recursive: true });
  const path = join(folder, "config.toml");
  const configure = (next: string) => writeFile(path, next);
  await configure(text(it.port));
  const open = (...args: string[]) =>
    new PretendTerminal(t, it.root, it.env, [ske, ...args]);
  /** The running session, whose kernel is stopped after the test. */
  const current = async () => {
    const status = await it.status();
    t.after(() => {
      try {
        process.kill(status.pid, "SIGKILL");
      } catch {
        // It has stopped.
      }
    });
    return status;
  };
  const sessions = async () =>
    (await it.ok("list", "--all", "--json")).trim().split("\n").length;
  return { ...it, path, configure, open, current, sessions };
}

const demo = (port: string) =>
  `[games.demo]\nhost = "127.0.0.1"\nport = ${port}\n`;

test("play starts a game that is not running, and joins it later", async (t) => {
  const it = await setUp(t, demo);
  const first = it.open("play", "demo");
  await first.ready("in control");
  const game = await it.connection();
  game.write("Welcome.\r\n");
  await first.until("Welcome.");
  const { session } = await it.current();
  // The shortcut joins the same session, without starting another.
  const second = it.open("demo");
  await second.ready("watching");
  await second.until("Welcome.");
  assert.equal((await it.current()).session, session);
  assert.equal(await it.sessions(), 1);
  for (const screen of [second, first]) {
    screen.type("\x03");
    assert.equal((await screen.left()).code, 0);
  }
});

test("--plain starts a game, too", async (t) => {
  const it = await setUp(t, demo);
  const screen = it.open("demo", "--plain");
  const game = await it.connection();
  game.write("Plain words.\r\n");
  // The line client prints; it does not draw a screen.
  await screen.until(() => screen.raw.includes("Plain words."), "a line");
  assert.ok(screen.raw.includes(`-- connected to 127.0.0.1:${it.port}`));
  await it.current();
  // Ctrl-D ends the input, which leaves.
  screen.type("\x04");
  assert.equal((await screen.left()).code, 0);
});

test("ctrl+c while a game starts leaves nothing running", async (t) => {
  const quiet = await standaloneGame(t);
  await quiet.silence();
  const it = await setUp(t, () => demo(quiet.port));
  const screen = it.open("play", "demo");
  await screen.ready(`connecting to 127.0.0.1:${quiet.port} · ctrl+c cancels`);
  await sleep(200);
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
  assert.deepEqual(processes(it.root), []);
  assert.equal((await it.run("status", "demo")).code, 1);
});

test("a signal while --plain starts a game leaves nothing running", async (t) => {
  const quiet = await standaloneGame(t);
  await quiet.silence();
  const it = await setUp(t, () => demo(quiet.port));
  const screen = it.open("play", "demo", "--plain");
  for (let waited = 0; processes(it.root).length === 0; waited += 20) {
    assert.ok(waited < 5_000, "nothing started");
    await sleep(20);
  }
  screen.type("\x03");
  const { code } = await screen.left();
  assert.equal(code, 130);
  assert.deepEqual(processes(it.root), []);
});

test("a game that fails to start can be tried again with ctrl+r", async (t) => {
  // Nothing listens on this port.
  const free = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => free.once("listening", resolve));
  const address = free.address();
  assert.ok(address !== null && typeof address === "object");
  free.close();
  const it = await setUp(t, () => demo(String(address.port)));
  const screen = it.open("play", "demo");
  await screen.ready("no connection · ctrl+r tries again · ctrl+c leaves");
  await screen.until(`-- no connection to 127.0.0.1:${address.port}`);
  // Now the file points at a game that answers.
  await it.configure(demo(it.port));
  screen.type(reconnectKey);
  await screen.until("in control");
  assert.equal(String((await it.current()).port), it.port);
  // The first session has no divider above it.
  assert.equal(screen.has("new session ·"), false);
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});

test("a name that is neither running nor a game says so", async (t) => {
  const it = await setUp(t, demo);
  const played = await it.run("play", "nosuch");
  assert.deepEqual(
    [played.code, played.stderr],
    [1, `ske: "nosuch" is not running, and is not a game in ${it.path}\n`],
  );
  const shortcut = await it.run("nosuch");
  assert.equal(shortcut.code, 64);
  assert.equal(
    shortcut.stderr.split("\n")[0],
    `ske: "nosuch" is not a command, a running session or a game in ${it.path}`,
  );
  // Not a name at all, so not a game either.
  const odd = await it.run("no such");
  assert.equal(odd.stderr.split("\n")[0], 'ske: unknown command "no such"');
  const option = await it.run("demo", "--force");
  assert.equal(option.stderr.split("\n")[0], "ske: play does not take --force");
});

test("a game named like a command is played with play, and reported", async (t) => {
  const it = await setUp(
    t,
    (port) =>
      `${demo(port)}\n[games.list]\nhost = "127.0.0.1"\nport = ${port}\n`,
  );
  // The command comes first.
  const listed = await it.run("list");
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(listed.stderr, "");
  const started = await it.run("start", "list");
  assert.equal(started.code, 0, started.stderr);
  assert.equal(
    started.stderr,
    'ske: the game "list" has the name of a command. Play it with "ske play list"\n',
  );
  await it.connection();
  await it.current().catch(() => undefined);
  await it.ok("stop", "list");
});

test("ctrl+r reads the file again before it connects", async (t) => {
  const it = await setUp(t, demo);
  const screen = it.open("demo");
  await screen.ready("in control");
  const first = await it.connection();
  await it.current();

  // The game moves to another port.
  const other = await standaloneGame(t);
  await it.configure(demo(other.port));
  first.end("Moving.\r\n");
  await screen.until("session ended");
  screen.type(reconnectKey);
  await screen.until(
    () => screen.has("new session ·") && screen.has("in control"),
    "the game at its new port",
  );
  assert.ok(screen.has(`-- connected to 127.0.0.1:${other.port}`));
  assert.equal(String((await it.current()).port), other.port);

  // A broken file fails, and works once it is mended.
  await it.configure(`[games.demo]\nhost = "127.0.0.1"\nport = = 1\n`);
  await other.stop();
  await screen.until("session ended");
  screen.type(reconnectKey);
  await screen.until("no connection · ctrl+r tries again · ctrl+c leaves");
  await screen.until(`-- ${it.path}: line 3, column`);

  // Without the game in the file, the last host and port are used.
  await it.configure("# no games\n");
  await standaloneGame(t, other.port);
  screen.type(reconnectKey);
  await screen.until(
    () => screen.has("in control") && !screen.has("no connection ·"),
    "the last host and port",
  );
  assert.equal(String((await it.current()).port), other.port);
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});
