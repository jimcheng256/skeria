import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { codes, startGame } from "../examples/practice-game.ts";
import { dialogue, expectedRecord } from "./txiki/dialogue.ts";
import { everyOption } from "./txiki/seams.ts";
import { world } from "./world.ts";
import project from "../package.json" with { type: "json" };

const inProject = (path: string) => resolve(import.meta.dirname, "..", path);

async function until(isTrue: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !isTrue(); waited += 5) {
    assert.ok(waited < 10_000, `timed out: ${what}`);
    await sleep(5);
  }
}

/** Install the program in an empty folder, as a user would. */
async function install(t: TestContext): Promise<string> {
  const folder = await mkdtemp("/tmp/skeria-install-");
  t.after(() => rm(folder, { recursive: true }));
  // The user's own sessions are no reason to refuse here.
  const tools = join(folder, "tools");
  await mkdir(tools);
  await writeFile(join(tools, "pgrep"), "#!/bin/sh\nexit 1\n");
  await chmod(join(tools, "pgrep"), 0o755);
  await new Promise<void>((done, fail) => {
    const env = { PATH: `${tools}:/usr/bin:/bin`, HOME: folder };
    const script = inProject("scripts/install.sh");
    execFile("/bin/sh", [script], { env }, (error) => {
      if (error === null) done();
      else fail(new Error(error.message));
    });
  });
  return join(folder, ".local/bin/ske");
}

/** Start the example observer, as a process of its own. */
function observe(t: TestContext, socket: string, checkpoint: string) {
  const script = inProject("examples/room-observer.ts");
  const child = spawn(process.execPath, [script, socket, checkpoint], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill("SIGKILL"));
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    output += text;
  });
  return {
    child,
    output: () => output,
    shows: (text: string) =>
      until(() => output.includes(text), `${text} in ${output}`),
  };
}

test("clients come and go while one login lasts", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, ok, start, follow, status } = await world(t, await install(t));
  const { session } = await start("demo", `${game.port}`);
  const socket = join(root, "run/skeria/demo.sock");
  const checkpoint = join(root, "observer.json");
  await until(() => game.players.length === 1, "the connection");
  const [player] = game.players;
  assert.ok(player);
  const sent: string[] = [];
  const type = async (client: ReturnType<typeof follow>, text: string) => {
    client.child.stdin.write(`${text}\n`);
    sent.push(text);
    await until(() => player.lines.length === sent.length, text);
  };

  // The program describes itself before anyone has logged in.
  await until(() => player.described.size === 4, "the description");
  await until(
    () => player.described.get(codes.TERMINAL_TYPE)?.length === 3,
    "the terminal types",
  );
  assert.deepEqual(
    [codes.TERMINAL_TYPE, codes.WINDOW_SIZE, codes.CHARSET, codes.GMCP].map(
      (it) => player.described.get(it),
    ),
    [
      ["Skeria", "xterm-256color", "MTTS 269"],
      ["100 by 24"],
      ["UTF-8"],
      [
        `Core.Hello {"client":"Skeria","version":"${project.version}"}`,
        'Core.Supports.Set ["Char 1","Room 1"]',
      ],
    ],
  );

  let terminal = follow("play", "demo");
  let observer = observe(t, socket, checkpoint);
  await type(terminal, "tester");
  await type(terminal, "synthetic-pass");
  await observer.shows("Room: Market Square, after 0 moves");
  await type(terminal, "north");
  await observer.shows("Room: North Road, after 1 moves");

  // At a breakpoint, the observer holds up neither play nor negotiation.
  observer.child.kill("SIGSTOP");
  const before = player.answers.length;
  player.command(codes.DO, 32);
  await until(() => player.answers.length > before, "negotiation");
  assert.deepEqual(player.answers.at(-1), [codes.WONT, 32]);
  await type(terminal, "north");
  player.announce("A crow caws.");
  await terminal.until("City Gate");
  await terminal.until("A crow caws.");
  assert.doesNotMatch(observer.output(), /Room: City Gate/);
  observer.child.kill("SIGCONT");
  await observer.shows("Room: City Gate, after 2 moves");

  // Killed, it goes on later from its own checkpoint.
  observer.child.kill("SIGKILL");
  await once(observer.child, "exit");
  const { seq } = JSON.parse(await readFile(checkpoint, "utf8")) as {
    seq: number;
  };
  await type(terminal, "south");
  await type(terminal, "south");
  observer = observe(t, socket, checkpoint);
  await observer.shows(`-- reading on from event ${seq}\n`);
  await observer.shows("Room: Market Square, after 4 moves");

  // Every client goes, and the game does not notice.
  terminal.child.kill("SIGKILL");
  observer.child.kill("SIGKILL");
  await Promise.all([
    once(terminal.child, "exit"),
    once(observer.child, "exit"),
  ]);
  player.announce("The bakery opens.");
  await until(() => player.lines.length === sent.length, "nothing new");
  terminal = follow("play", "demo");
  await terminal.until("The bakery opens.");
  await type(terminal, "east");
  await terminal.until("Bakery");
  observer = observe(t, socket, checkpoint);
  await observer.shows("Room: Bakery, after 5 moves");

  // One that reads it all at once comes to the same conclusions.
  const other = observe(t, socket, join(root, "other.json"));
  await other.shows("Room: Bakery, after 5 moves");
  const { latest } = await status();
  const read = async (path: string) =>
    JSON.parse(await readFile(path, "utf8")) as { seq: number };
  const states = [await read(checkpoint), await read(join(root, "other.json"))];
  assert.deepEqual(states[0], states[1]);
  assert.equal(states[0]?.seq, latest);

  await ok("stop", "demo");
  await terminal.until("-- the session has ended");
  await observer.shows("-- the session has ended");
  assert.equal(game.players.length, 1, "one connection, and so one login");
  assert.deepEqual(player.lines, [
    "tester",
    "synthetic-pass",
    "north",
    "north",
    "south",
    "south",
    "east",
  ]);

  // The whole history can be read again, and sends nothing.
  const replayed = (await ok("replay", session, "--json")).trim().split("\n");
  const seqs = replayed.map(
    (line) => (JSON.parse(line) as { event: { seq: number } }).event.seq,
  );
  assert.deepEqual(
    seqs,
    seqs.map((_, index) => index + 1),
  );
  assert.equal(player.lines.length, 7);
  const rooms = replayed
    .map(
      (line) => (JSON.parse(line) as { event: Record<string, string> }).event,
    )
    .filter((event) => event["package"] === "Room.Info")
    .map((event) => (JSON.parse(event["data"] ?? "") as { name: string }).name);
  assert.deepEqual(rooms, [
    "Market Square",
    "North Road",
    "City Gate",
    "North Road",
    "Market Square",
    "Bakery",
  ]);

  // Input sent under ECHO is the one thing that is left out.
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  for (const file of files.filter((it) => it.isFile())) {
    const text = await readFile(join(file.parentPath, file.name), "latin1");
    assert.ok(!text.includes("synthetic-pass"), file.name);
  }
});

for (const manner of ["whole", "one byte at a time"])
  test(`the built program records the stage 0 session, sent ${manner}`, async (t) => {
    const { root, start, connection } = await world(t);
    await start();
    const game = await connection();
    game.setNoDelay(true);
    const received: number[] = [];
    game.on("data", (bytes) => {
      if (typeof bytes !== "string") received.push(...bytes);
    });

    const client = createConnection(join(root, "run/skeria/demo.sock"));
    t.after(() => client.destroy());
    const send = (request: object) =>
      client.write(`${JSON.stringify({ v: 1, id: "a", ...request })}\n`);
    const record: string[][] = [];
    let tail = "";
    let grant = 0;
    createInterface({ input: client }).on("line", (line) => {
      const message = JSON.parse(line) as {
        type: string;
        grant: number;
        tail: { text: string };
        event: Record<string, string> & { cause?: { kind: string } };
      };
      if (message.type === "acquired") grant = message.grant;
      if (message.type === "tail") tail = message.tail.text;
      const { event } = message;
      if (message.type === "event" && event["kind"] !== "control")
        record.push(summarize(event));
    });
    send({ op: "acquire" });
    send({ op: "subscribe", after: 0 });
    await until(() => grant !== 0, "control");

    const wanted: number[] = [];
    let inputs = 0;
    for (const { from, bytes } of dialogue) {
      if (from === "server") {
        const parts =
          manner === "whole" ? [bytes] : Array.from(bytes, (it) => [it]);
        for (const part of parts) {
          game.write(Uint8Array.from(part));
          if (parts.length > 1) await sleep(1);
        }
        continue;
      }
      if (from === "client") {
        // Wait for all that comes before this command.
        const positions = expectedRecord.flatMap(([kind], index) =>
          kind === "input" ? [index] : [],
        );
        const before = expectedRecord.slice(0, positions[inputs]);
        await until(
          () =>
            JSON.stringify(record) === JSON.stringify(before) &&
            (inputs > 0 || tail === "Name: "),
          `what comes before command ${inputs + 1}: ${JSON.stringify(record)}`,
        );
        inputs++;
        const text = Buffer.from(bytes).toString("utf8").trimEnd();
        send({ op: "send", grant, text });
      }
      wanted.push(...bytes);
      await until(() => received.length >= wanted.length, "the answer");
    }
    game.end();
    await until(() => record.length >= expectedRecord.length, "the end");
    assert.deepEqual(record, expectedRecord);
    assert.deepEqual(received, wanted);
  });

test("packets may end anywhere in an option", async (t) => {
  const { start, connection, ok } = await world(t);
  const { session } = await start();
  const game = await connection();
  game.setNoDelay(true);
  let received: number[] = [];
  game.on("data", (bytes) => {
    if (typeof bytes !== "string") received.push(...bytes);
  });
  const bytes = Uint8Array.from(everyOption);

  // The first round agrees on a character set. The second is the one to match.
  game.write(bytes);
  await until(() => received.slice(-3).join() === "255,254,201", "the first");
  received = [];
  game.write(bytes);
  await until(() => received.slice(-3).join() === "255,254,201", "the second");
  const wanted = received;
  const cuts = [
    ...Array.from(bytes, (_, at) => [at]).slice(1),
    Array.from(bytes.keys()).slice(1),
  ];
  for (const cut of cuts) {
    received = [];
    let from = 0;
    for (const at of [...cut, bytes.length]) {
      game.write(bytes.subarray(from, at));
      from = at;
      // Long enough for the kernel to read what has arrived so far.
      if (at < bytes.length) await sleep(2);
    }
    await until(() => received.length >= wanted.length, `cut at ${cut.join()}`);
    assert.deepEqual(received, wanted, `cut at ${cut.join()}`);
  }
  await ok("stop", "demo");

  const events = (await ok("replay", session, "--json"))
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { event: Event }).event)
    .filter((event) => event["kind"] !== "charset")
    .map(({ kind, text, ending, side, option, enabled, data }) =>
      JSON.stringify({ kind, text, ending, side, option, enabled, data }),
    )
    .slice(1, -1);
  const rounds = cuts.length + 2;
  const perRound = events.length / rounds;
  assert.ok(perRound > 15 && Number.isInteger(perRound));
  for (let round = 1; round < rounds; round++)
    assert.deepEqual(
      events.slice(round * perRound, (round + 1) * perRound),
      events.slice(0, perRound),
    );
});

type Event = Record<string, unknown>;

/** An event in the form that the specification uses. */
function summarize(
  event: Record<string, unknown> & { cause?: { kind: string } },
): string[] {
  const text = (name: string) => event[name] as string;
  switch (event["kind"]) {
    case "line":
      return ["line", text("ending"), text("text")];
    case "option":
      return [
        "option",
        `${text("side")} ${text("option")} ${event["enabled"] === true ? "on" : "off"}`,
      ];
    case "input":
      return "text" in event ? ["input", text("text")] : ["input"];
    case "gmcp":
      return ["gmcp", text("direction"), text("package")];
    case "connection":
      return ["connection", event.cause?.kind ?? "open"];
    case "window":
      return [
        "window",
        `${String(event["columns"])}x${String(event["rows"])}${event["lent"] === true ? " lent" : ""}`,
      ];
    default:
      return [text("kind")];
  }
}
