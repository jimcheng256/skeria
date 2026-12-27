import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startGame } from "../examples/practice-game.ts";
import type { SessionEvent } from "../src/session/event.ts";
import { PretendTerminal } from "./pretend-terminal.ts";
import { ske, world } from "./world.ts";

function example(
  t: TestContext,
  root: string,
  file: string,
  ...args: string[]
) {
  const child = spawn(process.execPath, [
    resolve(import.meta.dirname, "../examples", file),
    join(root, "run/skeria/demo.sock"),
    ...args,
  ]);
  // One that is stopped would not end otherwise.
  t.after(() => child.kill("SIGKILL"));
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    output += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    errors += text;
  });
  const exited = once(child, "close", {
    signal: AbortSignal.timeout(15_000),
  }) as Promise<[number | null, string | null]>;
  void exited.catch(() => undefined);
  return {
    child,
    output: () => output,
    async until(wanted: RegExp, offset = 0) {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const match = wanted.exec(output.slice(offset));
        if (match !== null) return match;
        assert.ok(
          child.exitCode === null && Date.now() < deadline,
          `no ${wanted} in ${JSON.stringify({ output, errors })}`,
        );
        await sleep(10);
      }
    },
    async exits() {
      const [code] = await exited;
      assert.equal(code, 0, errors);
      return output;
    },
  };
}

test("the annotation example ties a live and replayed annotation to a journal line", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, start, follow, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const viewer = follow("tail", "demo", "--json");
  await viewer.until("Welcome to the practice game.");
  const target = viewer
    .output()
    .split("\n")
    .map(
      (line) =>
        /"seq":(\d+).*"text":"Welcome to the practice game\."/.exec(line)?.[1],
    )
    .find((seq) => seq !== undefined);
  assert.ok(target);
  const watcher = example(t, root, "annotation-client.ts");
  await watcher.until(/Live\./);
  const author = example(
    t,
    root,
    "annotation-client.ts",
    target,
    "line.label",
    '"welcome"',
  );
  const output = await author.exits();
  const [, seq] =
    new RegExp(`Annotated #${target} at #(\\d+)`).exec(output) ?? [];
  assert.ok(seq);
  await watcher.until(
    new RegExp(`Annotation #${seq} on #${target}.*\\[line.label\\]: "welcome"`),
  );
  const late = example(t, root, "annotation-client.ts");
  await late.until(new RegExp(`Replay #${seq} on #${target}`));
  await late.until(/Live\./);
  await ok("stop", "demo");
  await Promise.all([watcher.exits(), late.exits()]);
  const history = await ok("replay", session, "--json");
  assert.match(
    history,
    new RegExp(`"kind":"annotation".*"target":${target}\\b`),
  );
});

test("the draft demo observes the TUI and suggests edits without submitting them", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, env, start, status, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const play = () => new PretendTerminal(t, root, env, [ske, "play", "demo"]);
  const first = play();
  await first.ready("in control");
  const observer = example(t, root, "input-draft-client.ts", "draft watcher");
  await observer.until(/Live\./);
  first.type("unshared");
  await first.until("unshared");
  await sleep(350);
  assert.doesNotMatch(observer.output(), /unshared/);
  first.press("ctrl+c");
  await first.until(() => !first.has("unshared"), "cleared input");
  first.press("ctrl+c");
  assert.equal((await first.left()).code, 0);

  const tui = play();
  await tui.ready("in control");
  tui.type("tester");
  await observer.until(/Draft #\d+ revision \d+: "tester"/);
  tui.press("enter");
  await tui.until("Password:");
  await observer.until(/\(withdrawn\)/);
  tui.type("hidden-test-value");
  await tui.until("••");
  await sleep(350);
  assert.doesNotMatch(observer.output(), /hidden-test-value/);
  tui.press("enter");
  await tui.until("Market Square");

  tui.type("look");
  const [, number, revision] = await observer.until(
    /Draft #(\d+) revision (\d+): "look"/,
  );
  assert.ok(number && revision);
  const editor = (await status()).connected.find(
    ({ number: n }) => n === Number(number),
  );
  assert.equal(editor?.inputDrafts, "edit");
  observer.child.stdin.write(`suggest ${number} look north\n`);
  const [, inline] = await observer.until(/Forwarded (s\d+)/);
  await tui.until("look north");
  await tui.until("Ctrl+Y accepts suggestion");
  tui.press("ctrl+y");
  await observer.until(
    new RegExp(`Applied ${inline} by #${number}.*"look north"`),
  );

  let offset = observer.output().length;
  observer.child.stdin.write(`suggest-at ${number} ${revision} stale text\n`);
  await observer.until(/Forwarded s\d+/, offset);
  offset = observer.output().length;
  observer.child.stdin.write(`suggest ${number} look\n`);
  const [, replacement] = await observer.until(/Forwarded (s\d+)/, offset);
  await tui.until("Ctrl+Y to replace: look");
  assert.equal(tui.has("stale text"), false);
  assert.equal(tui.has("look north"), true);
  tui.press("ctrl+y");
  await observer.until(
    new RegExp(`Applied ${replacement} by #${number}.*"look"`),
  );
  const player = game.players[0];
  assert.ok(player);
  assert.equal(player.lines.includes("look"), false);
  offset = observer.output().length;
  tui.press("enter");
  await observer.until(/\(withdrawn\)/, offset);
  for (let waited = 0; !player.lines.includes("look"); waited += 10) {
    assert.ok(waited < 5000, "submit did not reach the practice game");
    await sleep(10);
  }

  // Tab takes over a suggestion as well, but only while nothing is typed. The
  // demo suggests only changes to a draft, so this goes without it.
  const suggest = connect(join(root, "run/skeria/demo.sock"));
  t.after(() => suggest.destroy());
  const offer = () =>
    suggest.write(
      `${JSON.stringify({ v: 1, id: "s", op: "suggest-input", to: Number(number), text: "north" })}\n`,
    );
  const looked = player.lines.length;
  offer();
  await tui.until("Tab or Ctrl+Y accepts suggestion");
  tui.type("no");
  offer();
  await tui.until(/^Ctrl\+Y accepts suggestion/m);
  tui.type("\t");
  await sleep(200);
  assert.ok(tui.has("Ctrl+Y accepts suggestion"), "Tab leaves the draft alone");
  tui.press("ctrl+c");
  await tui.until(() => !tui.has("Ctrl+Y"), "no suggestion");
  offer();
  await tui.until("Tab or Ctrl+Y accepts suggestion");
  tui.type("\t");
  await tui.until(
    () => tui.has("north") && !tui.has("Ctrl+Y"),
    "the suggestion as a draft",
  );
  await sleep(200);
  assert.equal(player.lines.length, looked, "Tab does not send it");
  tui.press("ctrl+c");

  await ok("stop", "demo");
  await observer.exits();
  const history = await ok("replay", session, "--json");
  assert.doesNotMatch(
    history,
    /input-draft|input-suggestion|stale text|look north|hidden-test-value/,
  );
  assert.match(history, /"kind":"input","text":"look"/);
});

test("the topic demo discovers hints and follows matching declared and undeclared topics", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, start, status, ok, follow } = await world(t);
  await start("demo", `${game.port}`);
  const journal = follow("tail", "demo", "--json");
  await journal.until("Welcome to the practice game.");
  const target =
    /"seq":(\d+)[^\n]*"text":"Welcome to the practice game\."/.exec(
      journal.output(),
    )?.[1];
  assert.ok(target);

  const publisher = example(t, root, "topic-client.ts", "publish", target);
  const [, number] = await publisher.until(/Publisher #(\d+)/);
  assert.ok(number);
  const watcher = example(t, root, "topic-client.ts", "watch", number);
  await watcher.until(/Discovered #\d+: \{"annotation":\["map"\]\}/);
  await watcher.until(/Live\./);
  publisher.child.stdin.write("post\n");
  await watcher.until(/Annotation \[map\.room\]/);
  await watcher.until(/Message \[map\.exit\]: Undeclared message\./);
  assert.doesNotMatch(watcher.output(), /mapper\.note|chat\.example/);

  publisher.child.stdin.write("withdraw\n");
  await publisher.until(/Hints withdrawn/);
  const peer = (await status()).connected.find(
    (client) => client.number === Number(number),
  );
  assert.ok(peer);
  assert.equal(peer.topics, undefined);
  const offset = watcher.output().length;
  publisher.child.stdin.write("post\n");
  await watcher.until(/Message \[map\.exit\]/, offset);
  assert.doesNotMatch(watcher.output(), /mapper\.note|chat\.example/);
  publisher.child.stdin.write("quit\n");
  await publisher.exits();
  await ok("stop", "demo");
  await watcher.exits();
});

test("the activity demo shows what a client does until it is stopped", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, start, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const watcher = example(t, root, "activity-client.ts", "watch");
  await watcher.until(/Nothing is running\./);
  const short = example(t, root, "activity-client.ts", "work", "2");
  await watcher.until(/#\d+: Counting pebbles, running, 1 of 2\./);
  await watcher.until(/#\d+ done: counted 2 pebbles +\{"counted":2\}/);
  short.child.stdin.end();
  await short.exits();
  const long = example(t, root, "activity-client.ts", "work", "1000");
  const [, activity] = await watcher.until(/#(\d+): [^\n]* of 1000\./);
  const late = example(t, root, "activity-client.ts", "watch");
  await late.until(/#\d+ is running: Counting pebbles/);
  watcher.child.stdin.write(`stop ${activity}\n`);
  await watcher.until(/#\d+ was asked to stop/);
  await late.until(
    /#\d+ stopped: +watcher asked, with \d+ left because of #\d+ \{"counted":\d+\}/,
  );
  long.child.stdin.end();
  await long.exits();
  // One that leaves in the middle ends, too.
  const leaving = example(t, root, "activity-client.ts", "work", "500");
  await watcher.until(/ of 500\./);
  leaving.child.stdin.end();
  await watcher.until(/#\d+ client-left/);
  await ok("stop", "demo");
  await watcher.exits();
  await late.exits();
  const history = await ok("replay", session, "--json");
  assert.match(history, /"kind":"activity-updated",/);
  assert.match(history, /"kind":"activity-stop",/);
  // Saved history says which request ended it.
  const events = history
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { event: SessionEvent }).event);
  const stop = events.find(({ kind }) => kind === "activity-stop");
  const ended = events.find(
    (event) => event.kind === "activity-ended" && event.outcome === "stopped",
  );
  assert.ok(ended?.kind === "activity-ended" && stop);
  assert.equal(ended.causedBy, stop.seq);
  assert.ok(typeof ended.data === "object");
  assert.doesNotMatch(history, /"kind":"input"/);
});

test("the command demo offers commands that another client lists and calls", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, start, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const caller = example(t, root, "command-client.ts", "call");
  await caller.until(/Nothing is offered\./);
  const provider = example(t, root, "command-client.ts", "offer");
  await provider.until(/Offered as #\d+/);
  const [, number] = await caller.until(/#(\d+) dice: \/roll SIDES/);
  assert.ok(number);
  caller.child.stdin.write(`${number} roll 1\n`);
  await caller.until(/Call #\d+ done: You roll 1\./);
  caller.child.stdin.write(`${number} roll none\n`);
  await caller.until(/Call #\d+ failed: /);
  caller.child.stdin.write(`${number} count 3\n`);
  await caller.until(/Call #\d+: 1 of 3/);
  await caller.until(/Call #\d+ done: Counted to 3\./);
  caller.child.stdin.write(`${number} count 1000\n`);
  await caller.until(/Call #\d+: 1 of 1000/);
  const [, call] = await caller.until(/Call #(\d+): 1 of 1000/);
  caller.child.stdin.write(`cancel ${call}\n`);
  await provider.until(/Call #\d+ was cancelled/);
  provider.child.stdin.end();
  await provider.exits();
  await caller.until(/Nothing is offered\.[^]*Nothing is offered\./);
  await ok("stop", "demo");
  await caller.exits();
  const history = await ok("replay", session, "--json");
  assert.match(history, /"kind":"call",.*"command":"roll"/);
  assert.match(history, /"kind":"call-ended",.*"outcome":"cancelled"/);
  assert.doesNotMatch(history, /"kind":"input"/);
});

test("the TUI lists the commands of other clients and calls them", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, env, start, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const screen = new PretendTerminal(t, root, env, [ske, "play", "demo"]);
  await screen.ready("in control");
  const provider = example(t, root, "command-client.ts", "offer");
  const [, number] = await provider.until(/Offered as #(\d+)/);

  screen.type("/");
  await screen.until("/roll SIDES");
  assert.ok(screen.has(`Roll a die · dice #${number}`));
  assert.ok(screen.has("/quit"));
  screen.type("ro");
  await screen.until(() => !screen.has("/quit"), "a shorter menu");
  // What is missing is asked for, and nothing is called.
  screen.press("enter");
  await screen.until("/roll SIDES needs SIDES");
  screen.type("1");
  await screen.until("/roll 1");
  screen.press("enter");
  await screen.until("-- /roll 1: You roll 1.");
  screen.type("/roll 0\r");
  await screen.until("-- /roll 0: failed: That needs a whole number from 1.");
  // All that follows at once, while the menu is still open.
  screen.type("/");
  await screen.until("/roll SIDES");
  screen.type("roll none\r");
  await screen.until("/roll SIDES needs a number for SIDES");
  assert.ok(screen.has("/roll none"));
  screen.press("ctrl+c");
  // The other client completes what is typed. Enter runs the choice.
  screen.type("/greet an");
  await screen.until("Ann of the Hill");
  assert.ok(screen.has("Anton") && !screen.has("Berta"));
  screen.press("down");
  await screen.until("→ Anton");
  screen.press("enter");
  await screen.until("-- /greet Anton: Hello, Anton!");
  // Tab only inserts it.
  screen.type("/greet hill");
  await screen.until("→ Ann of the Hill");
  screen.type("\t");
  await screen.until("/greet Ann of the Hill");
  assert.ok(!screen.has("Hello, Ann"));
  screen.press("enter");
  await screen.until("Hello, Ann of the Hill!");
  // Nobody answers for this, and what is typed is what is sent.
  screen.type("/greet Zoe\r");
  await screen.until("Hello, Zoe!");

  // Neither needs control.
  screen.press("ctrl+t");
  await screen.until("watching");
  screen.type("/count 1000\r");
  await screen.until(/\/count 1000: \d+ of 1000/);
  screen.type("/stop\r");
  await screen.until("-- /count 1000: cancelled");

  screen.type("/count 1000\r");
  await screen.until(/\/count 1000: \d+ of 1000/);
  screen.type("/ro");
  await screen.until("/roll SIDES");
  provider.child.stdin.end();
  await provider.exits();
  await screen.until("-- /count 1000: the client that offered it has left");
  // The menu is still open with what has gone.
  screen.press("enter");
  await screen.until("no such command");
  assert.ok(screen.has("/roll"));
  screen.press("ctrl+c");
  screen.type("/quit\r");
  assert.equal((await screen.left()).code, 0);
  const history = await ok("replay", session, "--json");
  assert.doesNotMatch(history, /"kind":"input"/);
  await ok("stop", "demo");
});

test("the TUI pins what clients do and can ask them to stop", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, env, start, ok } = await world(t);
  await start("demo", `${game.port}`);
  // One that runs already, and says nothing in the output yet.
  const first = example(t, root, "activity-client.ts", "work", "900");
  await first.until(/Started #\d+/);
  const screen = new PretendTerminal(t, root, env, [ske, "play", "demo"]);
  await screen.ready("in control");
  await screen.until(/^▌ Counting pebbles .* counter$/);
  await screen.until(/^▌ \d+ of 900 pebbles · Where the beach$/);
  assert.ok((screen.row("▌ Next:") ?? 0) < (screen.row("in control") ?? 0));
  // What is typed stays while it changes.
  screen.type("look aro");
  await screen.until("look aro");
  const [, before = ""] = /▌ (\d+) of 900/.exec(screen.show()) ?? [];
  await screen.until(() => {
    const [, now = ""] = /▌ (\d+) of 900/.exec(screen.show()) ?? [];
    return Number(now) > Number(before) + 2;
  }, "progress");
  assert.ok(screen.has("look aro"));
  screen.press("ctrl+c");

  // A small screen has one row for it.
  screen.resize(14, 60);
  await screen.until(/^▪ Counting pebbles · \d+ of 900 pebbles$/);
  screen.resize(30, 100);
  await screen.until("▌ Counting pebbles");

  // With two, it matters which.
  const second = example(t, root, "activity-client.ts", "work", "2");
  await screen.until("▪ Counting pebbles");
  await screen.until("-- Counting pebbles: counted 2 pebbles");
  second.child.stdin.end();
  await second.exits();
  await screen.until(() => !screen.has("▪ "), "one activity");
  screen.type("/stop\r");
  await screen.until(
    /^-- Counting pebbles: stopped: ske play asked, with \d+ left$/,
  );
  await screen.until(() => !screen.has("▌"), "no block");
  screen.type("/stop\r");
  await screen.until("nothing is running");

  const last = example(t, root, "activity-client.ts", "work", "900");
  await screen.until("▌ Counting pebbles");
  // One that is stuck does not answer.
  last.child.kill("SIGSTOP");
  screen.type("/stop\r");
  await screen.until("▌ Counting pebbles");
  await screen.until(/stopping · counter$/);
  await screen.until(
    "Counting pebbles has not stopped yet, but only you can send",
    "",
    8_000,
  );
  last.child.kill("SIGKILL");
  await screen.until("-- Counting pebbles: ended, because its client has left");
  await screen.until(() => !screen.has("▌"), "no block");
  screen.press("ctrl+c");
  assert.equal((await screen.left()).code, 0);
  await ok("stop", "demo");
});

test("a client borrows control for a call and gives it back", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, env, start, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const screen = new PretendTerminal(t, root, env, [ske, "play", "demo"]);
  await screen.ready("in control");
  // The game asks for a name and a password first.
  screen.type("Ann\r");
  await screen.until("hidden:");
  screen.type("secret\r");
  await screen.until(() => !screen.has("hidden:"), "the composer");
  const walker = example(t, root, "drive-client.ts", "300");
  await walker.until(/Offered/);
  const lent = "walker has control for now, ctrl+t stops it";
  const inputs = async () =>
    (await ok("replay", session, "--json"))
      .split("\n")
      .filter((line) => line.includes('"kind":"input"'))
      .map((line) => {
        const { event } = JSON.parse(line) as {
          event: { text: string; causedBy?: number };
        };
        return [event.text, event.causedBy !== undefined];
      });

  screen.type("/walk north, south\r");
  await screen.until(lent);
  await screen.until("▌ Walk");
  await screen.until("-- Walk: all sent");
  await screen.until("in control");
  screen.type("look\r");
  await screen.until("> look");
  assert.deepEqual((await inputs()).slice(2), [
    ["north", true],
    ["south", true],
    ["look", false],
  ]);

  // The first Ctrl-T asks, and control comes back when it has stopped.
  screen.type(`/walk ${"look, ".repeat(100)}\r`);
  await screen.until(lent);
  await screen.until("▌ Walk");
  // Nothing goes out in between.
  screen.type("dance");
  screen.press("enter");
  await screen.until("nothing was sent");
  assert.ok(screen.has("dance"));
  screen.press("ctrl+c");
  screen.press("ctrl+t");
  await screen.until("-- Walk: stopped on request");
  await screen.until("in control");

  // It is stuck, so the second one does not wait.
  screen.type(`/walk ${"look, ".repeat(100)}\r`);
  await screen.until("▌ Walk");
  walker.child.kill("SIGSTOP");
  screen.press("ctrl+t");
  await screen.until("walker is stopping, ctrl+t takes control now");
  screen.press("ctrl+t");
  await screen.until("in control");
  walker.child.kill("SIGCONT");
  await screen.until(/-- Walk: (stopped on request|control was taken)/);
  assert.ok(screen.has("in control"));

  // It leaves in the middle.
  screen.type(`/walk ${"look, ".repeat(100)}\r`);
  await screen.until("▌ Walk");
  await screen.until(lent);
  walker.child.kill("SIGKILL");
  await screen.until("-- Walk: ended, because its client has left");
  await screen.until("in control");

  // Whoever takes control without a call keeps it.
  await ok("send", "--take", "demo", "look");
  await screen.until("took control");
  await screen.until("watching, ctrl+t takes control");
  screen.press("ctrl+c");
  await screen.left();
  await ok("stop", "demo");
});

test("view client discovers publishers and refreshes silent changes across restarts", async (t) => {
  const { root, start, connection, ok } = await world(t);
  await start();
  (await connection()).resume();
  const reader = example(t, root, "view-client.ts", "150");
  await reader.until(/Unavailable/);
  const publisher = example(t, root, "view-publisher.ts");
  await publisher.until(/Ready/);
  await reader.until(/Value 0/);
  await reader.until(/Confirmed 0/);
  publisher.child.stdin.write("next\n");
  await reader.until(/Value 1/);
  publisher.child.stdin.write("quiet\n");
  await publisher.until(/Silent revision 2/);
  await reader.until(/Value 2/);
  let offset = reader.output().length;
  publisher.child.stdin.write("quit\n");
  await publisher.exits();
  await reader.until(/Unavailable/, offset);
  const replacement = example(t, root, "view-publisher.ts");
  await replacement.until(/Ready/);
  await reader.until(/Value 0/, offset);
  await ok("stop", "demo");
  await reader.until(/Disconnected/);
  await replacement.exits();
  offset = reader.output().length;
  await start();
  (await connection(2)).resume();
  const last = example(t, root, "view-publisher.ts");
  await last.until(/Ready/);
  await reader.until(/Value 0/, offset);
  assert.equal(reader.output().match(/Selected /g)?.length, 3);
});

test("a lost first refresh is retried without any new publication", async (t) => {
  const { root, start, connection } = await world(t);
  await start();
  (await connection()).resume();
  const publisher = example(t, root, "view-publisher.ts");
  await publisher.until(/Ready/);
  publisher.child.stdin.write("quiet\ndrop\n");
  await publisher.until(/Dropping next request/);
  const reader = example(t, root, "view-client.ts");
  await publisher.until(/Dropped request/);
  await reader.until(/Refresh timed out/);
  await reader.until(/Value 1/);
});

test("grid readers resize independently and discard a delayed view", async (t) => {
  const { root, start, connection } = await world(t);
  await start();
  (await connection()).resume();
  const pub = example(t, root, "view-publisher.ts");
  await pub.until(/Ready/);
  pub.child.stdin.write("next\nstats\n");
  await pub.until(/Grids built 0/);
  const reader = (side: string) =>
    example(t, root, "view-client.ts", "60000", side, side);
  const a = reader("40"),
    b = reader("50");
  await a.until(/Grid 40x40 revision 1\n(?:\d{40}\n){40}/);
  await b.until(/Grid 50x50 revision 1\n(?:\d{50}\n){50}/);
  pub.child.stdin.write("hold\n");
  await pub.until(/Holding next grid/);
  a.child.stdin.write("resize 35 22\n");
  await pub.until(/Held snapshot/);
  a.child.stdin.write("resize 12 7\nresize 42 19\n");
  await a.until(/Grid 42x19 revision 1\n(?:\d{42}\n){19}/);
  pub.child.stdin.write("release\nnext\n");
  await a.until(/Grid 42x19 revision 2/);
  await b.until(/Grid 50x50 revision 2/);
  assert.doesNotMatch(a.output(), /Grid (35x22|50x50)/);
  assert.doesNotMatch(b.output(), /Grid (40x40|42x19|35x22)/);
  a.child.stdin.write("quit\n");
  await a.exits();
  pub.child.stdin.write("next\n");
  await b.until(/Grid 50x50 revision 3/);
  b.child.stdin.write("quit\n");
  await b.exits();
  const offset = pub.output().length;
  pub.child.stdin.write("stats\nnext\nstats\n");
  const counts = await pub.until(
    /Grids built (\d+)\nGrids built (\d+)/,
    offset,
  );
  assert.equal(counts[1], counts[2]);
  const c = reader("40");
  await c.until(/Grid 40x40 revision 4/);
});
