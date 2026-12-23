/* eslint no-control-regex: "off" -- These look for escape sequences. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startGame } from "../examples/practice-game.ts";
import { PretendTerminal } from "./pretend-terminal.ts";
import { collect, ske, world } from "./world.ts";

const echoOn = Buffer.from([0xff, 0xfb, 1]);
const echoOff = Buffer.from([0xff, 0xfc, 1]);

async function setUp(t: TestContext) {
  const it = await world(t);
  const { pid, session } = await it.start();
  const game = await it.connection();
  const open = (args: readonly string[], env: NodeJS.ProcessEnv = {}) =>
    new PretendTerminal(t, it.root, { ...it.env, ...env }, [ske, ...args]);
  const play = async (...args: string[]) => {
    const screen = open(["play", "demo", ...args]);
    await screen.ready("in control");
    return screen;
  };
  return { ...it, pid, session, game, open, play };
}

test("play shows colors, and finishes a line in place", async (t) => {
  const { game, play } = await setUp(t);
  game.write(
    "\x1b[32mGreen\x1b[0m and \x1b[1;38;2;255;135;0morange\x1b[0m 市場\r\n\x1b[1;31mHP 10\x1b[0m > ",
  );
  const screen = await play();
  await screen.until("HP 10 >");
  const row = screen.row("Green and orange 市場") ?? 0;
  assert.match(screen.styled.get(row) ?? "", /\x1b\[0;38;5;2mGreen/);
  assert.match(screen.styled.get(row) ?? "", /\x1b\[0;1;38;2;255;135;0morange/);
  assert.match(screen.styled.get(row + 1) ?? "", /\x1b\[0;1;38;5;1mHP 10/);
  game.write("and more");
  await screen.until("HP 10 > and more");
  game.write(" done\r\nNext");
  await screen.until("Next");
  assert.equal(
    [...screen.rows.values()].filter((text) => text.includes("HP 10")).length,
    1,
  );
});

test("a style goes on where a long line wraps", async (t) => {
  const { game, play } = await setUp(t);
  const screen = await play();
  // A curly underline, which Pi TUI does not know.
  game.write(`\x1b[4:3;31m${"wave ".repeat(30)}end\x1b[0m\r\n`);
  await screen.until("end");
  assert.match(
    screen.styled.get(screen.row("end") ?? 0) ?? "",
    /^\x1b\[[\d;]*38;5;1/,
  );
});

test("short output sits above the status line and scrolls when it overflows", async (t) => {
  const { game, play } = await setUp(t);
  const screen = await play();
  game.write("First transcript row.\r\nDraft prompt");
  await screen.until("Draft prompt");
  const statusRow = screen.row("in control");
  assert.ok(statusRow);
  assert.equal(screen.row("Draft prompt"), statusRow - 1);
  assert.equal(screen.row("First transcript row."), statusRow - 2);
  assert.equal(screen.rows.get(1), "");

  game.write("\r\n" + "More transcript.\r\n".repeat(10) + "Newest row.\r\n");
  await screen.until("Newest row.");
  assert.equal(screen.row("Newest row."), statusRow - 1);

  screen.resize(8, 80);
  await screen.until(
    () => Math.max(...screen.rows.keys()) === 8,
    "shorter screen",
  );
  assert.equal(screen.has("First transcript row."), false);
  assert.equal(screen.row("More transcript."), 1);
  assert.equal(screen.row("Newest row."), (screen.row("in control") ?? 0) - 1);

  screen.resize(24, 80);
  await screen.until("First transcript row.");
  assert.equal(screen.rows.get(1), "");
  assert.equal(screen.row("Newest row."), (screen.row("in control") ?? 0) - 1);
});

test("NO_COLOR leaves only the text", async (t) => {
  const { game, open } = await setUp(t);
  game.write("\x1b[32mGreen\x1b[0m\r\n");
  const screen = open(["play", "demo"], { NO_COLOR: "1" });
  await screen.ready("Green");
  assert.doesNotMatch(
    screen.styled.get(screen.row("Green") ?? 0) ?? "",
    /38;5/,
  );
});

test("output does not disturb what is being typed", async (t) => {
  const { game, play } = await setUp(t);
  const received = collect(game);
  const screen = await play();
  screen.type("say hel");
  await screen.until("say hel");
  game.write("A crow caws.\r\n".repeat(60));
  game.write("The last one.\r\nHP 5 > ");
  await screen.until("The last one.");
  screen.type("lo 市場");
  await screen.until("say hello 市場");
  screen.type("\r");
  await received("say hello 市場\r\n");
  await screen.until("> say hello 市場");
});

test("several lines and empty ones are sent in order", async (t) => {
  const { game, play } = await setUp(t);
  const received = collect(game);
  const screen = await play();
  screen.type("look\r");
  await received("look\r\n");
  screen.type("\r");
  await received("look\r\n\r\n");
  screen.type("\x1b[200~north\neast\x1b[201~\rwest\r");
  await received("look\r\n\r\nnorth\r\neast\r\nwest\r\n");
});

test("a password is never drawn, and the draft returns", async (t) => {
  const { game, open, play } = await setUp(t);
  const received = collect(game);
  const screen = await play();
  screen.type("half a command");
  await screen.until("half a command");
  game.write("Password: ");
  game.write(echoOn);
  await screen.until("hidden:");
  assert.equal(screen.has("half a command"), false);
  screen.type("s3cretX\x7f\r");
  // First the kernel agrees to ECHO, with bytes that are not text.
  await received("\ufffd\ufffd\u0001s3cret\r\n");
  await screen.until("> (hidden)");
  game.write(echoOff);
  game.write("\r\nWelcome\r\n");
  await screen.until(
    () => screen.has("Welcome") && screen.has("half a command"),
    "draft",
  );
  // It is not in the history of the composer, either.
  screen.type("\x03\x1b[A");
  await sleep(100);
  assert.doesNotMatch(screen.raw, /s3cret/);
  // Another client that comes while input is hidden learns that, too.
  game.write("Again: ");
  game.write(echoOn);
  await screen.until("hidden:");
  const late = open(["play", "demo"]);
  await late.ready("hidden:");
  await late.until("watching");
});

test("control can be lost, taken and given back", async (t) => {
  const { game, ok, open, play } = await setUp(t);
  const received = collect(game);
  const screen = await play();
  screen.type("my draft");
  await screen.until("my draft");
  await ok("send", "demo", "stolen", "--take");
  await screen.until("ske send took control");
  screen.type("\r");
  await screen.until("nothing was sent");
  assert.ok(screen.has("my draft"), "the draft is kept");
  screen.type("\x14");
  await screen.until("in control");
  screen.type("\r");
  await received("stolen\r\nmy draft\r\n");

  const other = open(["play", "demo"]);
  await other.ready("another client has control");
  screen.type("\x14");
  await screen.until("watching");
  await ok("send", "demo", "free");
  await other.until("> free");
  const third = open(["play", "demo", "--take"]);
  await third.ready("in control");
});

test("pressing a key once does one thing", async (t) => {
  const { play } = await setUp(t);
  const screen = await play();
  screen.press("ctrl+t");
  await screen.until("watching");
  await sleep(100);
  assert.ok(screen.has("watching"), "control came back");
  screen.type("draft");
  await screen.until("draft");
  screen.press("ctrl+c");
  await screen.until(() => !screen.has("draft"), "an empty composer");
  await sleep(100);
  assert.equal(screen.hasEnded, false, "it left as well");
  screen.press("ctrl+c");
  assert.equal((await screen.left()).code, 0);
});

test("leaving keeps the session, and its end keeps the output", async (t) => {
  const { game, pid, play, status } = await setUp(t);
  const first = await play();
  first.type("draft\x03");
  await first.until(() => !first.has("draft"), "an empty composer");
  first.type("\x03");
  assert.deepEqual(await first.left(), { code: 0, after: "" });
  assert.equal((await status()).pid, pid);

  const screen = await play();
  game.end("Goodbye.\r\nunfinished");
  await screen.until("session ended · ctrl+r connects again · ctrl+c leaves");
  await screen.until("-- the session has ended");
  assert.ok(screen.has("Goodbye.") && screen.has("unfinished"));
  screen.type("late\r");
  await screen.until("nothing was sent: ctrl+r connects again");
  screen.type("\x03\x04");
  assert.equal((await screen.left()).code, 0);
});

test("a kernel that is killed leaves a readable screen", async (t) => {
  const { game, pid, play } = await setUp(t);
  const screen = await play();
  game.write("The last words.\r\n");
  await screen.until("The last words.");
  process.kill(pid, "SIGKILL");
  await screen.until("lost the session · ctrl+r tries to rejoin");
  assert.ok(screen.has("The last words."));
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});

test("signals restore the terminal and keep the session", async (t) => {
  const { pid, play, status } = await setUp(t);
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
    ["SIGHUP", 129],
  ] as const) {
    const screen = await play();
    process.kill(screen.pid, signal);
    assert.deepEqual(await screen.left(), { code, after: "" }, signal);
  }
  const screen = await play();
  screen.hangUp();
  for (let waited = 0; (await status()).clients > 0; waited += 20) {
    assert.ok(waited < 5_000, "it is still there");
    await sleep(20);
  }
  assert.equal((await status()).pid, pid);
});

test("a new size is followed, also while scrolled back", async (t) => {
  const { game, play } = await setUp(t);
  for (let line = 1; line <= 200; line++) game.write(`number ${line}.\r\n`);
  const screen = await play();
  await screen.until("number 200.");
  screen.type("\x1b[5~");
  await screen.until("scrolled back");
  screen.resize(15, 40);
  await screen.until(
    () => Math.max(...screen.rows.keys()) >= 1 && screen.has("scrolled back"),
    "a new screen",
  );
  screen.type("\x1b[1;5F");
  await screen.until("number 200.");
});

test("--plain, a pipe and TERM=dumb give the line client", async (t) => {
  const { game, follow, open } = await setUp(t);
  game.write("Hello.\r\n");
  const plain = open(["play", "demo", "--plain"]);
  const dumb = open(["play", "demo"], { TERM: "dumb" });
  for (const terminal of [plain, dumb]) {
    await terminal.until(() => terminal.raw.includes("Hello."), "a line");
    assert.doesNotMatch(terminal.raw, /\x1b\[\?1049h/);
  }
  const piped = follow("play", "demo");
  await piped.until("Hello.");
  assert.doesNotMatch(piped.output(), /\x1b/);
});

test("ctrl+c leaves the line client, and the session goes on", async (t) => {
  const { game, open, status, pid } = await setUp(t);
  game.write("Hello.\r\n");
  const plain = open(["play", "demo", "--plain"]);
  await plain.until(() => plain.raw.includes("Hello."), "a line");
  // The terminal makes Ctrl-C a signal, which ends the program.
  plain.type("\x03");
  assert.equal((await plain.left()).code, 130);
  const after = await status();
  assert.deepEqual([after.pid, after.connection.name], [pid, "connected"]);
});

test("a session that is not running is an ordinary error", async (t) => {
  const { open } = await setUp(t);
  const terminal = open(["play", "nothing"]);
  await terminal.until(() => terminal.raw.includes("is not running"), "error");
  assert.doesNotMatch(terminal.raw, /\x1b/);
  assert.equal((await terminal.left()).code, 1);
});

test("much output at once stays quick to type into", async (t) => {
  const { game, play } = await setUp(t);
  const screen = await play();
  const lines = Array.from(
    { length: 20_000 },
    (_, at) => `${at + 1} \x1b[3${at % 8}mthe road\x1b[0m runs north\r\n`,
  );
  if (!game.write(lines.join(""))) void once(game, "drain");
  screen.type("typed meanwhile");
  await screen.until("typed meanwhile");
  const last = "20000 the road runs north";
  assert.equal(screen.has(last), false, "it did not wait for the output");
  await screen.until(last, "", 30_000);
  screen.type("\x1b[1;5H");
  await screen.until("10001 the road runs north");
  assert.equal(screen.has("10000 the road runs north"), false);
  screen.type(key("o", 6));
  await screen.until("scrollback is full");
});

test("older history keeps the view and draft while live output continues", async (t) => {
  const { game, play, status } = await setUp(t);
  game.write(
    Array.from(
      { length: 110 },
      (_, index) => `road marker ${index + 1}\r\n`,
    ).join(""),
  );
  while ((await status()).latest < 111) await sleep(10);
  const screen = await play("--last", "40");
  await screen.until("road marker 110");
  screen.type("look at the road");
  await screen.until("look at the road");
  screen.type("\x1b[1;5H");
  await screen.until("road marker 71");
  const anchor = screen.row("road marker 71");
  screen.type(key("o", 6));
  game.write("new live output\r\n");
  await screen.until("start of history");
  assert.equal(screen.row("road marker 71"), anchor);
  assert.equal(screen.has("look at the road"), true);
  screen.type("\x1b[5~");
  await screen.until("road marker 50");
  screen.type("\x1b[1;5F");
  await screen.until("new live output");
});

test("the practice game, from its login to the end", async (t) => {
  const game = await startGame(0);
  t.after(() => {
    game.close();
  });
  const it = await world(t);
  await it.start("practice", `${game.port}`);
  const screen = new PretendTerminal(t, it.root, it.env, [
    ske,
    "play",
    "practice",
  ]);
  await screen.ready("Name:");
  await screen.until("in control");
  screen.type("Robin\r");
  await screen.until("hidden:");
  screen.type("s3cret\r");
  await screen.until("Hello, Robin.");
  screen.type("north\r");
  await screen.until("North Road");
  screen.type("quit\r");
  await screen.until("session ended · ctrl+r connects again · ctrl+c leaves");
  assert.doesNotMatch(screen.raw, /s3cret/);
});

/** A key with Ctrl (5), Alt (3), or Ctrl and others, in the Kitty protocol. */
const key = (name: string, modifiers = 5) =>
  `\x1b[${name.charCodeAt(0)};${modifiers}u`;

test("the composer has the editing keys that the documentation lists", async (t) => {
  const { play } = await setUp(t);
  const screen = await play();
  const composer = () => screen.rows.get(29) ?? "";
  for (const [typed, expected] of [
    ["one two three", "one two three"],
    [`${key("a")}X`, "Xone two three"],
    [key("-"), "one two three"],
    [`${key("e")}X`, "one two threeX"],
    ["\x7f", "one two three"],
    [key("w"), "one two"],
    [key("y"), "one two three"],
    [`${key("b", 3)}X`, "one two Xthree"],
    [`\x7f${key("k")}`, "one two"],
    [key("y"), "one two three"],
    [`\x1b[1;3DX`, "one two Xthree"],
    [`\x7f${key("d", 3)}`, "one two"],
    [`\x1b[1;5DX`, "one Xtwo"],
    [`\x7f${key("u")}`, "two"],
    [key("y"), "one two"],
    [key("y", 3), "threetwo"],
    // There is a space at the end.
    [`\x1b[F${key("b")}${key("b")}X`, "threetwXo"],
    ["\x7f\x1b[HX", "Xthreetwo"],
    [`${key("f")}Y`, "XtYhreetwo"],
    [`${key("]")}eZ`, "XtYhrZeetwo"],
    [`${key("]", 7)}tW`, "XWtYhrZeetwo"],
    [`\x1b[H\x1b[3~${key("d")}`, "tYhrZeetwo"],
    [`${key("f", 3)}X`, "tYhrZeetwoX"],
    ["\x1b\x7f", ""],
    ["one two\x1b[H\x1b[3;3~", " two"],
    ["\x1b[1;3CX", " twoX"],
    ["\x1b[H\x1b[1;5CY", " twoXY"],
  ] as const) {
    screen.type(typed);
    await screen.until(
      () => composer() === expected,
      `${expected} after ${JSON.stringify(typed)}`,
    );
  }
});

test("several lines are sent as several commands", async (t) => {
  const { game, play } = await setUp(t);
  const received = collect(game);
  const screen = await play();
  screen.type(`north\x1b[13;2ueast${key("j")}south`);
  await screen.until("south");
  await received("");
  screen.type("\r");
  await received("north\r\neast\r\nsouth\r\n");
});

test("searching finds older output and leaves the draft alone", async (t) => {
  const { game, play } = await setUp(t);
  const received = collect(game);
  const filler = (name: string) =>
    Array.from({ length: 100 }, (_, at) => `${name} ${at}\r\n`).join("");
  game.write(`Needle one\r\n${filler("a")}Needle two\r\n${filler("b")}`);
  const screen = await play();
  await screen.until("b 99");
  screen.type(`draft${key("f", 6)}`);
  await screen.until("Find in transcript");
  screen.type("needle");
  const matches = async (...keys: string[]) => {
    for (const typed of keys) {
      const isOne = screen.has("Needle one");
      screen.type(typed);
      await screen.until(isOne ? "Needle two" : "Needle one");
    }
  };
  await screen.until(
    () => screen.has("Needle one") || screen.has("Needle two"),
    "match",
  );
  await matches("\r", "\x1b[13;2u", key("g"), key("g", 6));
  screen.type("\x1b[27u");
  await screen.until(() => !screen.has("Shift+Enter"), "closed search");
  assert.ok(screen.has("Needle"), "it scrolled away");
  screen.type(key("f", 6));
  await screen.until("Find in transcript");
  screen.type(key("f", 6));
  await screen.until(() => !screen.has("Shift+Enter"), "closed search");
  screen.type("\x1b[1;5H");
  await screen.until("Needle one");
  screen.type("\x1b[1;5F");
  await screen.until("b 99");
  assert.equal(screen.rows.get(29), "draft");
  await received("");
});

test("a slash never reaches the game by mistake", async (t) => {
  const { game, play, ok } = await setUp(t);
  const received = collect(game);
  const screen = await play();
  screen.type("/");
  await screen.until("List the commands");
  screen.type("\x1b[27u");
  await screen.until(() => !screen.has("List the commands"), "a closed menu");
  screen.type("who");
  await screen.until("/who");
  screen.press("enter");
  await screen.until("no such command");
  assert.ok(screen.has("/who"));
  screen.press("ctrl+c");
  await screen.until(() => !screen.has("/who"), "an empty composer");
  screen.type("\\/who\r");
  await received("/who\r\n");
  await screen.until("> /who");
  // Several lines are for the game as they are.
  screen.type("\x1b[200~/one\ntwo\x1b[201~\r");
  await received("/who\r\n/one\r\ntwo\r\n");
  // All at once, so that the menu cannot keep up.
  screen.type("/help\r");
  await screen.until("-- commands:");

  game.write(echoOn);
  await screen.until("hidden:");
  screen.type("/quit\r");
  await received("/who\r\n/one\r\ntwo\r\n\ufffd\ufffd\u0001/quit\r\n");
  game.write(echoOff);
  await screen.until(() => !screen.has("hidden:"), "the composer");
  screen.type("/control\r");
  await screen.until("watching");
  screen.type("/control\r");
  await screen.until("in control");
  screen.type("/reconnect\r");
  await screen.until("nothing to reconnect");
  await ok("stop", "demo");
  await screen.until("session ended");
  screen.type("/quit\r");
  assert.equal((await screen.left()).code, 0);
});
