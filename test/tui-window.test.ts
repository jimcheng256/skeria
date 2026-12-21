import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { doNaws, sizesTold } from "./fixtures.ts";
import { PretendTerminal } from "./pretend-terminal.ts";
import { ske, world } from "./world.ts";

/** A session that a game has asked for the window size, and what it was told. */
async function setUp(t: TestContext, ...options: string[]) {
  const it = await world(t);
  const ready = JSON.parse(
    await it.ok("start", "demo", "127.0.0.1", it.port, "--json", ...options),
  ) as { pid: number };
  t.after(() => {
    try {
      process.kill(ready.pid, "SIGKILL");
    } catch {
      // It has stopped.
    }
  });
  const game = await it.connection();
  const told = sizesTold(game);
  game.write(doNaws);
  // A pretend terminal is 100 columns by 30 rows at first.
  const play = async (...more: string[]) => {
    const screen = new PretendTerminal(t, it.root, it.env, [
      ske,
      "play",
      "demo",
      ...more,
    ]);
    await screen.until(" · ", "the status line");
    return screen;
  };
  return { ...it, told, play };
}

test("under follow, the screen in control lends its size, raised to the floor", async (t) => {
  const { told, play } = await setUp(t, "--size", "80x24", "--follow");
  await told.until(["80x24"]);
  const screen = await play();
  await screen.until("in control");
  await told.until(["80x24", "100x30"]);
  assert.equal(screen.has("game at"), false);

  screen.resize(40, 120);
  await told.until(["80x24", "100x30", "120x40"]);
  // Narrower than the floor, the game is told 40 columns, and that shows.
  screen.resize(30, 36);
  for (let waited = 0; told.sizes().length < 4; waited += 10) {
    assert.equal(screen.has("game at"), false, "while the size is on its way");
    assert.ok(waited < 5_000, "the size was not sent");
    await sleep(10);
  }
  await told.until(["80x24", "100x30", "120x40", "40x30"]);
  await screen.until("game at 40 cols");
  screen.resize(30, 100);
  await told.until(["80x24", "100x30", "120x40", "40x30", "100x30"]);
  await screen.until(() => !screen.has("game at"), "the notice gone");
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
  // Leaving restores the preset.
  await told.until(["80x24", "100x30", "120x40", "40x30", "100x30", "80x24"]);
});

test("under fixed, nothing is lent, and a narrow screen says how wide the game is", async (t) => {
  const { told, play } = await setUp(t);
  await told.until(["100x24"]);
  const screen = await play();
  await screen.until("in control");
  screen.resize(30, 60);
  await screen.until("game at 100 cols");
  screen.resize(30, 100);
  await screen.until(() => !screen.has("game at"), "the notice gone");
  await sleep(500);
  assert.deepEqual(told.sizes(), ["100x24"]);
});

test("a narrow watcher sees the width that another screen lent, until it takes control", async (t) => {
  const { told, play } = await setUp(t, "--follow");
  await told.until(["100x24"]);
  const first = await play();
  await first.until("in control");
  await told.until(["100x24", "100x30"]);
  const second = await play();
  await second.until("watching");
  second.resize(30, 70);
  await second.until("game at 100 cols");
  await sleep(500);
  assert.deepEqual(
    told.sizes(),
    ["100x24", "100x30"],
    "a watcher lends nothing",
  );
  // Taking control applies its size at once.
  second.press("ctrl+t");
  await second.until("in control");
  await told.until(["100x24", "100x30", "70x30"]);
  await second.until(() => !second.has("game at"), "the notice gone");
  assert.equal(first.has("game at"), false);
});
