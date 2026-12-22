import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createConnection, createServer, type Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startGame } from "../examples/practice-game.ts";
import { PretendTerminal } from "./pretend-terminal.ts";
import { ske, world } from "./world.ts";

/** The bridge's port, which cannot be changed yet. */
const bridgePort = 7575;
const IAC = 255;
const [WILL, WONT, DO, GA] = [251, 252, 253, 249];
const ECHO = 1;

async function isFree(port: number): Promise<boolean> {
  const server = createServer();
  server.on("error", () => undefined);
  server.listen(port, "127.0.0.1");
  const [result] = (await Promise.race([
    once(server, "listening").then(() => [true]),
    once(server, "error").then(() => [false]),
  ])) as [boolean];
  if (result) await new Promise((done) => server.close(done));
  return result;
}

/** A MUD client: bytes in and out, as a string of one character each. */
async function mudClient() {
  const socket: Socket = createConnection(bridgePort, "127.0.0.1");
  socket.on("error", () => undefined);
  await once(socket, "connect");
  let received = "";
  let closed = false;
  socket.setEncoding("latin1").on("data", (part: string) => {
    received += part;
  });
  socket.on("close", () => {
    closed = true;
  });
  const bytes = (...parts: (string | number[])[]) =>
    parts
      .map((part) =>
        typeof part === "string"
          ? Buffer.from(part, "utf8").toString("latin1")
          : Buffer.from(part).toString("latin1"),
      )
      .join("");
  return {
    socket,
    received: () => received,
    send: (...parts: (string | number[])[]) => {
      socket.write(Buffer.from(bytes(...parts), "latin1"));
    },
    async shows(...parts: (string | number[])[]) {
      const wanted = bytes(...parts);
      for (let waited = 0; !received.includes(wanted); waited += 10) {
        assert.ok(
          waited < 10_000,
          `no ${JSON.stringify(wanted)} in ${JSON.stringify(received.slice(-400))}`,
        );
        await sleep(10);
      }
    },
    async closes() {
      for (let waited = 0; !closed; waited += 10) {
        assert.ok(waited < 10_000, "the bridge did not hang up");
        await sleep(10);
      }
    },
  };
}

async function exitOf(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode;
  const [code] = (await once(child, "exit")) as [number | null];
  return code;
}

test("a MUD client plays a session through the bridge", async (t) => {
  if (!(await isFree(bridgePort))) {
    t.skip(`port ${bridgePort} is in use by another program`);
    return;
  }
  const game = await startGame(0);
  t.after(game.close);
  const { run, ok, start, follow, status } = await world(t);

  const missing = await run("bridge", "demo");
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /"demo" is not running/);

  await start("demo", `${game.port}`);
  const bridge = follow("bridge", "demo");
  await bridge.until(`at 127.0.0.1 port ${bridgePort}`);

  const mud = await mudClient();
  await mud.shows(
    "-- connected to 127.0.0.1:",
    `${game.port}\r\nWelcome to the practice game.\r\n`,
    "-- the lines above came before you connected\r\nName: ",
  );
  mud.send("tester\r\n");
  // The game hides the password, and so does the client.
  await mud.shows([IAC, WILL, ECHO]);
  mud.send([IAC, DO, ECHO]);
  await mud.shows("Password: ");
  mud.send("secret\r\n");
  await mud.shows([IAC, WONT, ECHO]);
  // Styles arrive as the game sent them, and prompts are marked with GA,
  // because the client did not agree to EOR.
  await mud.shows("Hello, tester.\r\n\u001b[1;32mMarket Square\u001b[0m\r\n");
  await mud.shows("> ", [IAC, GA]);

  const { connected } = await status();
  const telnet = connected.find(({ name }) => name?.startsWith("telnet "));
  assert.match(telnet?.name ?? "", /^telnet 127\.0\.0\.1:\d+$/);
  assert.equal(telnet?.controlling, true);
  const inputs = (await ok("replay", (await status()).session, "--json"))
    .trim()
    .split("\n")
    .map(
      (text) => (JSON.parse(text) as { event: Record<string, unknown> }).event,
    )
    .filter(({ kind }) => kind === "input");
  assert.deepEqual(
    inputs.map(({ text, omitted, client }) => [
      text ?? omitted,
      (client as { name?: string } | undefined)?.name,
    ]),
    [
      ["tester", telnet.name],
      ["echo", telnet.name],
    ],
  );

  // Another client takes control, and the MUD client is told.
  await ok("send", "demo", "look", "--take");
  await mud.shows("-- ske send took control\r\n");
  mud.send("north\r\n");
  await mud.shows("-- not sent: ");
  assert.equal(
    game.players[0]?.lines.includes("north"),
    false,
    "nothing was sent",
  );

  // Stopping the bridge leaves the session running.
  bridge.child.kill("SIGTERM");
  await mud.shows("-- the bridge has stopped\r\n");
  await mud.closes();
  assert.equal(await exitOf(bridge.child), 143);
  assert.equal((await status()).connection.name, "connected");

  // A bridge ends with its session.
  const again = follow("bridge", "demo", "--take", "--last", "0");
  await again.until(`at 127.0.0.1 port ${bridgePort}`);
  const second = await mudClient();
  await sleep(200);
  second.send("look\r\n");
  await second.shows("\u001b[1;32mMarket Square\u001b[0m\r\n");
  assert.equal(
    second.received().includes("Welcome to the practice game."),
    false,
    "no history with --last 0",
  );
  await ok("stop", "demo");
  await second.shows("-- the session has ended\r\n");
  await second.closes();
  assert.equal(await exitOf(again.child), 0);
  assert.match(again.output(), /the session "demo" has ended/);
});

function messageClient(t: TestContext, root: string, name: string) {
  const child = spawn(process.execPath, [
    resolve(import.meta.dirname, "../examples/message-client.ts"),
    join(root, "run/skeria/demo.sock"),
    name,
  ]);
  t.after(() => child.kill());
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    output += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    errors += text;
  });
  return {
    child,
    output: () => output,
    send: (line: string) => child.stdin.write(`${line}\n`),
    async until(wanted: RegExp) {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const match = wanted.exec(output + errors);
        if (match !== null) return match;
        assert.ok(
          child.exitCode === null && Date.now() < deadline,
          `${name}: no ${wanted} in ${JSON.stringify({ output, errors })}`,
        );
        await sleep(10);
      }
    },
  };
}

test("the messaging example broadcasts and replies alongside all three viewers", async (t) => {
  if (!(await isFree(bridgePort))) {
    t.skip(`port ${bridgePort} is in use by another program`);
    return;
  }
  const game = await startGame(0);
  t.after(game.close);
  const { root, env, start, follow, status, ok } = await world(t);
  await start("demo", `${game.port}`);
  const plain = follow("play", "demo", "--plain");
  await plain.until("Welcome to the practice game.");
  const tui = new PretendTerminal(t, root, env, [ske, "play", "demo"]);
  await tui.ready("watching");
  const bridge = follow("bridge", "demo");
  await bridge.until(`at 127.0.0.1 port ${bridgePort}`);
  const mud = await mudClient();
  t.after(() => mud.socket.destroy());
  await mud.shows("-- the lines above came before you connected");

  const alice = messageClient(t, root, "Alice");
  const bob = messageClient(t, root, "Bob");
  await Promise.all([
    alice.until(/Live\. Commands:/),
    bob.until(/Live\. Commands:/),
  ]);
  const [, aliceNumber] = await alice.until(/Client #(\d+)/);
  const [, bobNumber] = await bob.until(/Client #(\d+)/);
  alice.send("broadcast demo Ready.");
  const [, seq] = await alice.until(/Posted #(\d+)/);
  await bob.until(
    new RegExp(
      `Message #${seq} from Alice \\(#${aliceNumber}\\) \\(broadcast\\)`,
    ),
  );
  const notice = `-- Alice (#${aliceNumber}) [demo]: Ready.`;
  await Promise.all([
    plain.until(notice),
    tui.until(notice),
    mud.shows(notice, "\r\n"),
  ]);

  bob.send(`reply ${aliceNumber} ${seq} demo Thanks.`);
  const [, reply] = await bob.until(/Posted #(\d+)/);
  await alice.until(
    new RegExp(
      `Message #${reply} from Bob \\(#${bobNumber}\\) \\(to #${aliceNumber} reply to #${seq}\\)`,
    ),
  );
  assert.doesNotMatch(alice.output(), /Message #\d+ from Alice/);

  const { connected, session } = await status();
  const telnet = connected.find(({ name }) => name?.startsWith("telnet "));
  assert.ok(telnet);
  alice.send("direct 999999 demo Missing.");
  await alice.until(/unknown-client/);
  alice.send(`direct ${telnet.number} demo Telnet only.`);
  await mud.shows(`-- Alice (#${aliceNumber}) [demo]: Telnet only.\r\n`);

  // A later broadcast advances every viewer beyond both direct messages.
  alice.send("broadcast demo Finished.");
  await bob.until(/Message #\d+ from Alice .*Finished\./);
  await Promise.all([
    plain.until("Finished."),
    tui.until("Finished."),
    mud.shows("Finished."),
  ]);
  assert.doesNotMatch(plain.output(), /Thanks\.|Telnet only\./);
  assert.equal(tui.has("Thanks."), false);
  assert.equal(tui.has("Telnet only."), false);
  assert.doesNotMatch(mud.received(), /Thanks\./);
  assert.doesNotMatch(bob.output(), /Thanks\.|Telnet only\./);
  assert.deepEqual(game.players[0]?.lines, []);

  const late = messageClient(t, root, "Late");
  await late.until(new RegExp(`Replay #${seq} from Alice`));
  await late.until(/Live\. Commands:/);
  assert.doesNotMatch(late.output(), /Thanks\.|Telnet only\./);
  for (const client of [alice, bob, late]) {
    client.send("quit");
    const [code] = (await once(client.child, "exit", {
      signal: AbortSignal.timeout(5000),
    })) as [number | null];
    assert.equal(code, 0);
  }
  await ok("stop", "demo");
  const journal = await ok("replay", session, "--json");
  assert.match(journal, new RegExp(`"replyTo":${seq}\\b`));
});
