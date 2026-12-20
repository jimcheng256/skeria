/* eslint no-control-regex: "off" -- These look for escape sequences. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection, type Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { PretendTerminal } from "./pretend-terminal.ts";
import { collect, ske, world } from "./world.ts";

const reconnectKey = "\x12";
const shade = "\x1b[48;5;236m";

async function setUp(t: TestContext, gamePort?: string) {
  const it = await world(t);
  const { pid, session } = await it.start("demo", gamePort);
  // A standalone game is not the world's.
  const game = gamePort === undefined ? await it.connection() : undefined;
  const open = (args: readonly string[]) =>
    new PretendTerminal(t, it.root, it.env, [ske, ...args]);
  const play = async (ready = "in control") => {
    const screen = open(["play", "demo"]);
    await screen.ready(ready);
    return screen;
  };
  /** The running session, whose kernel is stopped after the test. */
  const current = async () => {
    const status = await it.status();
    t.after(() => {
      if (alive(status.pid)) process.kill(status.pid, "SIGKILL");
    });
    return status;
  };
  const sessions = async () =>
    (await it.ok("list", "--all", "--json")).trim().split("\n").length;
  return {
    ...it,
    pid,
    session,
    game: game as Socket,
    open,
    play,
    current,
    sessions,
  };
}

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** The kernels and launchers of this test alone. Their arguments have its folder. */
function processes(root: string): string[] {
  const all = execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="]);
  return all
    .toString()
    .split("\n")
    .filter((line) => / (start|serve) /.test(line) && line.includes(root));
}

/** How wide a row is drawn, with its padding. */
const widthOf = (styled: string) =>
  styled.replace(/\x1b(\[[\d;:?]*[A-Za-z]|\][^\x07]*\x07)/g, "").length;

/** The rows that show a divider, as drawn. */
const dividers = (screen: PretendTerminal) =>
  [...screen.styled.values()].filter((row) => row.includes(shade));

/** Where the first row with each text is, top to bottom. */
function inOrder(screen: PretendTerminal, ...texts: string[]): void {
  const rows = texts.map((text) => screen.row(text) ?? -1);
  assert.ok(
    rows.every((row, at) => row > (rows[at - 1] ?? 0)),
    `${texts.join(", ")} at ${rows.join(", ")}\n${screen.show()}`,
  );
}

test("reconnecting starts a new session below a divider", async (t) => {
  const { game, connection, play, current, sessions, session } = await setUp(t);
  const oldReceived = collect(game);
  const screen = await play();
  game.write("In the first session.\r\n");
  await screen.until("In the first session.");
  screen.type("draft");
  game.end("Goodbye.\r\n");
  await screen.until("session ended · ctrl+r connects again · ctrl+c leaves");

  screen.type(reconnectKey);
  await screen.until("new session ·");
  await screen.until("in control");
  const newGame = await connection(2);
  const received = collect(newGame);
  newGame.write("In the second session.\r\n");
  await screen.until("In the second session.");
  inOrder(
    screen,
    "In the first session.",
    "Goodbye.",
    "new session ·",
    "In the second session.",
  );
  const divider = screen.row("new session ·") ?? 0;
  assert.match(screen.rows.get(divider + 1) ?? "", /^-- connected to /);
  assert.equal(dividers(screen).length, 1);
  for (const row of dividers(screen)) assert.equal(widthOf(row), 100);

  // The draft stayed, and the next command goes to the new game only.
  assert.ok(screen.has("draft"), "the draft is kept");
  screen.type("\x15look\r");
  await received("look\r\n");
  await oldReceived("");

  const now = await current();
  assert.notEqual(now.session, session);
  assert.equal(await sessions(), 2);

  // The divider fills its row at another width, too.
  screen.resize(30, 60);
  await screen.until(
    () => dividers(screen).some((row) => widthOf(row) === 60),
    "a divider 60 wide",
  );
  for (const row of dividers(screen)) assert.equal(widthOf(row), 60);
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});

test("reconnecting three times in a row keeps each session apart", async (t) => {
  const { game, connection, play, current, sessions } = await setUp(t);
  const screen = await play();
  // Tall enough for all four sessions at once.
  screen.resize(60, 100);
  const games: Socket[] = [game];
  const received = [collect(game)];
  const ids = new Set<string>([(await current()).session]);
  game.write("Session 0 says hello.\r\n");
  await screen.until("Session 0 says hello.");
  for (let count = 1; count <= 3; count++) {
    (games.at(-1) as Socket).end(`Session ${count - 1} ends.\r\n`);
    await screen.until(`Session ${count - 1} ends.`);
    await screen.until("session ended");
    screen.type(reconnectKey);
    await screen.until(
      () => dividers(screen).length === count && screen.has("in control"),
      `divider ${count}`,
    );
    const next = await connection(count + 1);
    games.push(next);
    received.push(collect(next));
    next.write(`Session ${count} says hello.\r\n`);
    await screen.until(`Session ${count} says hello.`);
    screen.type(`command ${count}\r`);
    await (received.at(-1) as (wanted: string) => Promise<void>)(
      `command ${count}\r\n`,
    );
    ids.add((await current()).session);
  }
  // Each earlier game got nothing after its end.
  for (const [at, wait] of received.slice(0, -1).entries())
    await wait(at === 0 ? "" : `command ${at}\r\n`);
  assert.equal(ids.size, 4);
  assert.equal(await sessions(), 4);
  inOrder(
    screen,
    "Session 0 says hello.",
    "Session 0 ends.",
    "Session 1 says hello.",
    "Session 1 ends.",
    "Session 2 says hello.",
    "Session 2 ends.",
    "Session 3 says hello.",
  );
  const rows = [...screen.rows].sort(([a], [b]) => a - b);
  const dividerRows = rows
    .filter(([, text]) => text.includes("new session ·"))
    .map(([row]) => row);
  const endRows = [0, 1, 2].map((at) => screen.row(`Session ${at} ends.`));
  const helloRows = [1, 2, 3].map((at) =>
    screen.row(`Session ${at} says hello.`),
  );
  for (const at of [0, 1, 2]) {
    const divider = dividerRows[at] ?? -1;
    assert.ok(
      (endRows[at] ?? Infinity) < divider && divider < (helloRows[at] ?? -1),
      `divider ${at + 1} sits between its sessions\n${screen.show()}`,
    );
  }
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});

test("a kernel that was killed can be replaced", async (t) => {
  const { pid, connection, play, current } = await setUp(t);
  const screen = await play();
  process.kill(pid, "SIGKILL");
  await screen.until("the session stopped answering · ctrl+r connects again");
  screen.type(reconnectKey);
  await screen.until(
    () => screen.has("new session ·") && screen.has("in control"),
    "a new session",
  );
  const received = collect(await connection(2));
  screen.type("look\r");
  await received("look\r\n");
  assert.notEqual((await current()).pid, pid);
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});

/**
 * A game in a process of its own, so that it can be stopped and silenced.
 * Without a port, it takes any free one.
 */
async function standaloneGame(t: TestContext, port = "0") {
  const code = `const s = require("net").createServer((c) => c.on("error", () => {})).listen({ port: ${port}, host: "127.0.0.1", backlog: 1 }, () => console.log(s.address().port));`;
  const child = spawn(process.execPath, ["-e", code]);
  t.after(() => child.kill("SIGKILL"));
  const [printed] = (await once(child.stdout, "data")) as [Buffer];
  return {
    port: printed.toString().trim(),
    async stop() {
      child.kill("SIGKILL");
      await once(child, "exit");
    },
    /** Neither accept nor refuse another connection. */
    async silence() {
      child.kill("SIGSTOP");
      // The system still accepts a few by itself.
      for (let count = 0; count < 8; count++) {
        const socket = createConnection(Number(this.port), "127.0.0.1");
        socket.on("error", () => undefined);
        t.after(() => socket.destroy());
      }
      await sleep(200);
    },
  };
}

test("a game that does not answer fails, and ctrl+r tries again", async (t) => {
  const game = await standaloneGame(t);
  const { play, current } = await setUp(t, game.port);
  const screen = await play();
  await game.stop();
  await screen.until("session ended");
  screen.type(reconnectKey);
  await screen.until("no connection · ctrl+r tries again · ctrl+c leaves");
  await screen.until(`-- no connection to 127.0.0.1:${game.port}`);
  screen.type("late\r");
  await screen.until("nothing was sent: ctrl+r connects again");

  await standaloneGame(t, game.port);
  screen.type(reconnectKey);
  await screen.until(
    () => screen.has("new session ·") && screen.has("in control"),
    "a new session",
  );
  await current();
  assert.ok(screen.has("late"), "the draft is kept");
  screen.type("\x15\x03");
  assert.equal((await screen.left()).code, 0);
});

test("cancelling a reconnect leaves no process behind", async (t) => {
  const game = await standaloneGame(t);
  const { play, root, pid } = await setUp(t, game.port);
  const screen = await play();
  await game.silence();
  process.kill(pid, "SIGTERM");
  await screen.until("session ended");
  for (let waited = 0; processes(root).length > 0; waited += 20) {
    assert.ok(waited < 5_000, "the old kernel is still there");
    await sleep(20);
  }
  screen.type(reconnectKey);
  await screen.until(`connecting to 127.0.0.1:${game.port} · ctrl+c cancels`);
  await screen.until(() => processes(root).length === 2, "two processes");
  screen.type("draft\x03");
  await screen.until("session ended · ctrl+r connects again");
  for (let waited = 0; processes(root).length > 0; waited += 20) {
    assert.ok(waited < 5_000, processes(root).join("\n"));
    await sleep(20);
  }
  assert.ok(screen.has("draft"), "the draft is kept");
  assert.equal(dividers(screen).length, 0);

  // Leaving while it connects stops it as well.
  screen.type(reconnectKey);
  await screen.until(() => processes(root).length === 2, "two processes");
  screen.hangUp();
  for (let waited = 0; processes(root).length > 0; waited += 20) {
    assert.ok(waited < 5_000, processes(root).join("\n"));
    await sleep(20);
  }
});

test("two screens that reconnect at once end up in one new session", async (t) => {
  const { game, play, root, current, sessions } = await setUp(t);
  const first = await play();
  const second = await play("watching");
  game.end("Goodbye.\r\n");
  await first.until("session ended");
  await second.until("session ended");
  first.type(reconnectKey);
  second.type(reconnectKey);
  for (const screen of [first, second])
    await screen.until(
      () =>
        screen.has("new session ·") &&
        (screen.has("in control") || screen.has("watching")),
      "the new session",
    );
  const { session } = await current();
  assert.equal(await sessions(), 2, `only one new session for ${session}`);
  const kernels = processes(root).filter((line) => / serve /.test(line));
  assert.equal(kernels.length, 1, kernels.join("\n"));
  for (const screen of [first, second]) {
    screen.type("\x03");
    assert.equal((await screen.left()).code, 0);
  }
});

const loadOlder = "\x1b[111;6u";

test("older pages of a session go below its own divider", async (t) => {
  const { game, connection, open, play, current } = await setUp(t);
  // Few enough events that every session fits on the screen.
  const first = open(["play", "demo", "--last", "5"]);
  await first.ready("in control");
  first.resize(60, 100);
  const second = await play("watching");
  game.write("old A\r\nold B\r\n");
  await first.until("old B");

  /** The other screen reconnects first, and the game says ten lines. */
  const nextSession = async (count: number, name: string) => {
    await first.until("session ended");
    await second.until("session ended");
    second.type(reconnectKey);
    await second.until(
      () => second.has("in control") && dividers(second).length === count,
      `${name} on the other screen`,
    );
    const next = await connection(count + 1);
    next.write(
      Array.from({ length: 10 }, (_, at) => `${name} ${at + 1}\r\n`).join(""),
    );
    await second.until(`${name} 10`);
    await current();
    // This screen joins it, and sees only the last five events.
    first.type(reconnectKey);
    await first.until(
      () => dividers(first).length === count && first.has(`${name} 10`),
      `${name} on this screen`,
    );
    assert.equal(first.has(`${name} 5`), false, `${name} 5 is not loaded yet`);
    first.type(loadOlder);
    await first.until(`${name} 1`);
    await first.until("start of history");
    return next;
  };

  game.end("old ends.\r\n");
  const two = await nextSession(1, "two");
  inOrder(first, "old A", "old B", "new session ·", "two 1", "two 5", "two 6");
  const divider = first.row("new session ·") ?? 0;
  assert.match(first.rows.get(divider + 1) ?? "", /^-- connected to /);

  two.end("two ends.\r\n");
  await nextSession(2, "three");
  const rows = [...first.rows].sort(([a], [b]) => a - b);
  const [one, newest] = rows
    .filter(([, text]) => text.includes("new session ·"))
    .map(([row]) => row);
  const at = (text: string) => first.row(text) ?? -1;
  assert.ok(
    at("old B") < (one ?? -1) &&
      (one ?? -1) < at("two 1") &&
      at("two 10") < at("two ends.") &&
      at("two ends.") < (newest ?? -1) &&
      (newest ?? -1) < at("three 1") &&
      at("three 5") < at("three 6"),
    `each page sits in its own session\n${first.show()}`,
  );
  assert.match(first.rows.get((newest ?? 0) + 1) ?? "", /^-- connected to /);
  for (const screen of [first, second]) {
    screen.type("\x03");
    assert.equal((await screen.left()).code, 0);
  }
});
