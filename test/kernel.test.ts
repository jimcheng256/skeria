import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { once } from "node:events";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { SessionEvent } from "../src/session/event.ts";
import { collect, ske, world, type Result } from "./world.ts";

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
  assert.equal(found.latest, 5);
  // Asking for status is not taking part, so the asker is not listed.
  assert.equal(found.clients, 2);
  assert.deepEqual(
    found.connected.map(({ number, name }) => [number, name]),
    [
      [1, "ske tail"],
      [2, "ske tail"],
    ],
  );
  assert.equal(
    (await status()).latest,
    found.latest,
    "status records no events",
  );
  const shown = await ok("status", "demo");
  assert.match(
    shown,
    /^clients +2\n {9}client 1 {2}ske tail\n {9}client 2 {2}ske tail\n$/m,
  );
  assert.doesNotMatch(json.output(), /"kind":"client"/);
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
  assert.match(await ok("list", "--all"), / demo\n1 session, .*\n$/);
  assert.match(
    await ok("replay", session.slice(-8)),
    /^-- connected .*\nCafé Square\nNorth Road\nName: \n-- disconnected .*\n$/,
  );
  const last = await ok("replay", session, "--after", "4", "--json");
  const events = last
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { event: SessionEvent }).event);
  assert.deepEqual(
    events.map(({ seq, kind }) => [seq, kind]),
    [
      [5, "client"],
      [6, "line"],
      [7, "connection"],
      [8, "client"],
      [9, "client"],
    ],
  );
  assert.equal(events[2]?.client, undefined, "stop is a signal");
  assert.equal(
    events.filter((event) => event.kind === "client" && event.state === "left")
      .length,
    2,
  );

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
  assert.equal((await status()).latest, total + 3);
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

test("serve stays in the foreground and stops on Ctrl-C, SIGTERM or a closed terminal", async (t) => {
  const { port, connection, follow, run } = await world(t);
  // SIGHUP is what a terminal sends when it closes.
  for (const [count, signal] of [
    [1, "SIGINT"],
    [2, "SIGTERM"],
    [3, "SIGHUP"],
  ] as const) {
    const serving = follow("serve", "demo", "127.0.0.1", port);
    await serving.until("\n");
    assert.equal(
      (JSON.parse(serving.output()) as { ready: { pid: number } }).ready.pid,
      serving.child.pid,
    );
    await connection(count);
    const ended = once(serving.child, "exit");
    serving.child.kill(signal);
    assert.deepEqual(await ended, [0, null], signal);
    assert.equal((await run("status", "demo")).code, 1, signal);
  }
});

test("questions use up no client numbers", async (t) => {
  const { start, connection, ok } = await world(t);
  const { session } = await start();
  (await connection()).resume();
  for (let asked = 0; asked < 3; asked++)
    assert.doesNotMatch(await ok("status", "demo"), /client \d/);
  await ok("list");
  await ok("send", "demo", "look");
  const input = (await ok("replay", session, "--json"))
    .trim()
    .split("\n")
    .map((text) => JSON.parse(text) as { event: Record<string, unknown> })
    .find(({ event }) => event["kind"] === "input")?.event;
  assert.deepEqual(input?.["client"], { number: 1, name: "ske send" });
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

test("a started kernel keeps no file of its starter's, and stop removes its socket", async (t) => {
  const { root, env, port, connection, ok } = await world(t);
  const inherited = join(root, "inherited");
  const file = openSync(inherited, "w");
  // The starter has it open as its fourth file, which a child would inherit.
  const starting = spawn(ske, ["start", "demo", "127.0.0.1", port, "--json"], {
    env,
    stdio: ["ignore", "pipe", "pipe", file],
  });
  closeSync(file);
  let stdout = "";
  starting.stdout?.on("data", (bytes: Buffer) => (stdout += bytes.toString()));
  assert.deepEqual(await once(starting, "exit"), [0, null]);
  const { pid } = JSON.parse(stdout) as { pid: number };
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has stopped.
    }
  });
  await connection();
  const files = await new Promise<string>((done) => {
    execFile("/usr/sbin/lsof", ["-p", `${pid}`, "-Fn"], (_error, out) => {
      done(out);
    });
  });
  assert.ok(files.includes("demo.lock"), "lsof shows no files");
  assert.ok(!files.includes(inherited), files);
  await ok("stop", "demo");
  await assert.rejects(stat(join(root, "run/skeria/demo.sock")), {
    code: "ENOENT",
  });
});

test("of several starts at once, one wins", async (t) => {
  const { run, port, connection, status, ok } = await world(t);
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      run("start", "demo", "127.0.0.1", port, "--json"),
    ),
  );
  const winners = results.filter(({ code }) => code === 0);
  assert.equal(winners.length, 1, JSON.stringify(results));
  for (const loser of results.filter(({ code }) => code !== 0))
    assert.match(loser.stderr, /already running/);
  const [winner] = winners;
  await connection();
  const { pid } = JSON.parse(winner?.stdout ?? "") as { pid: number };
  assert.equal((await status()).pid, pid);
  await ok("stop", "demo");
});

test("a slow reader gets everything", async (t) => {
  const { start, connection, follow, ok, status } = await world(t);
  const { session } = await start();
  const socket = await connection();
  const total = 20_000;
  socket.write(
    Array.from(
      { length: total },
      (_, index) => `line ${index} ${"x".repeat(90)}\r\n`,
    ).join(""),
  );
  while ((await status()).latest <= total) await sleep(10);
  await ok("stop", "demo");

  const { child, output } = follow("replay", session);
  const ended = once(child, "close");
  child.stdout.pause();
  await sleep(500);
  child.stdout.resume();
  assert.deepEqual(await ended, [0, null]);
  assert.equal(output().split("\n").length, total + 3);
});

test("GMCP is recorded but does not crowd out the lines", async (t) => {
  const { start, connection, follow, ok, status } = await world(t);
  const { session } = await start();
  const socket = await connection();
  const message = Buffer.concat([
    Buffer.from([255, 250, 201]),
    Buffer.from('Char.Vitals {"hp":10}'),
    Buffer.from([255, 240]),
  ]);
  socket.write(Buffer.from([255, 251, 201]));
  socket.write("Market Square\r\n");
  for (let count = 0; count < 100; count++) socket.write(message);
  socket.write("You wa");
  socket.write(message);
  socket.write("ve.\r\n");
  while ((await status()).latest < 107) await sleep(10);

  // First, because a player's control is an event too.
  const data = follow("tail", "demo", "--json", "--last", "3");
  await data.until("You wave.");
  const views = [
    follow("play", "demo"),
    follow("tail", "demo"),
    follow("tail", "demo", "--last", "5"),
  ];
  await Promise.all(views.map((view) => view.until("You wave.\n")));
  for (const view of views) {
    assert.match(view.output(), /Market Square\nYou wave\.\n/);
    assert.doesNotMatch(view.output(), /Vitals/);
  }
  assert.equal(data.output().match(/Char\.Vitals/g)?.length, 2);
  await ok("stop", "demo");
  assert.doesNotMatch(await ok("replay", session), /Vitals/);
  const events = await ok("replay", session, "--json");
  assert.equal(events.match(/Char\.Vitals/g)?.length, 101);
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

test("commands can be sent by hand and by scripts", async (t) => {
  const { start, connection, follow, ok, run } = await world(t);
  const { session } = await start();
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
  assert.match(
    await ok("status", "demo"),
    /client \d+ {2}ske play --plain \(in control\)/,
  );

  // Suspended, the player cannot cooperate, and need not.
  player.child.kill("SIGSTOP");
  await ok("send", "demo", "stop", "--take");
  player.child.kill("SIGCONT");
  await player.until("-- ske send took control\n");
  player.child.stdin.write("west\n");
  await player.until("-- not sent: you do not have control\n");
  await received("look\r\n--odd  one\r\nnorth\r\nsouth\r\nstop\r\n");
  assert.doesNotMatch(player.output(), /> north/, "its own are not repeated");
  assert.match(player.output(), /> stop\n/);
  await ok("disconnect", "demo");
  const journal = (await ok("replay", session, "--json"))
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { event: SessionEvent }).event);
  assert.deepEqual(
    journal
      .filter((event) => event.kind === "input")
      .map((event) => [
        "text" in event ? event.text : undefined,
        event.client?.name,
      ]),
    [
      ["look", "ske send"],
      ["--odd  one", "ske send"],
      ["north", "ske play --plain"],
      ["south", "ske play --plain"],
      ["stop", "ske send"],
    ],
  );
  const closed = journal.find(
    (event) => event.kind === "connection" && event.state === "closed",
  );
  assert.equal(closed?.client?.name, "ske disconnect");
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
    new RegExp(`^${session.slice(-8)} .* demo\\n1 session, .*\\n$`),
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
  assert.equal((await ok("list", "--all", "--json")).split("\n").length, 2);
  assert.equal((await run("serve", "demo", "127.0.0.1", "1")).code, 1);
  await start("other");
  process.kill(first.pid, "SIGKILL");
  await sleep(100);
  const next = await start();
  assert.notEqual(next.session, first.session);
  assert.equal((await status()).session, next.session);
  assert.equal(
    (await ok("list", "--all", "--json")).split("\n").length,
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
    `data/skeria/history/${session}/lock`,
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
  const [session = ""] = await readdir(history);
  assert.match(
    await ok("list", "--all", "--history", history),
    / demo\n1 session, /,
  );
  assert.equal((await run("list", "--history", history)).code, 64);
  assert.equal((await run("remove", session)).code, 1);
  await ok("remove", session, "--history", history);
  assert.deepEqual(await readdir(history), []);
});

test("saved sessions can be removed, but not while they are recorded", async (t) => {
  const { root, start, connection, status, ok, run } = await world(t);
  const history = join(root, "data/skeria/history");
  const sessions: string[] = [];
  for (const count of [1, 2, 3]) {
    sessions.push((await start()).session);
    (await connection(count)).write("Hello\r\n");
    if (count < 3) await ok("stop", "demo");
  }
  const [first = "", second = "", current = ""] = sessions;
  while ((await status()).written < 2) await sleep(10);

  const listed = (await ok("list", "--all", "--json")).trim().split("\n");
  for (const line of listed) {
    const { id, bytes } = JSON.parse(line) as { id: string; bytes: number };
    const file = join(history, id, "000000000001.jsonl");
    if (id !== current) assert.equal(bytes, (await stat(file)).size);
  }
  assert.match(
    await ok("list", "--all"),
    /^(.*Z +[\d.]+ K?B {2}demo\n){2}.*demo {2}\(running\)\n3 sessions, [\d.]+ K?B\n$/,
  );

  // One that cannot be removed spares the others.
  const refused = await run("remove", first, "nothing", current, second);
  assert.deepEqual(
    [refused.code, refused.stdout, refused.stderr],
    [
      1,
      "",
      `ske: nothing was removed:\n  nothing  no such session\n  ${current}  it is being recorded or removed\n`,
    ],
  );
  assert.deepEqual((await readdir(history)).sort(), [...sessions].sort());

  // By the end of the ID, or all of it, or both for the same session.
  const [short, other] = [second.slice(-8), first.slice(-8)];
  assert.match(
    await ok("remove", short, first, second),
    new RegExp(`^removed ${short}, .*B\\nremoved ${other}, .*B\\n$`),
  );
  assert.deepEqual(await readdir(history), [current]);
  assert.match(await ok("replay", current), /\nHello\n/);

  // A crash frees the session.
  process.kill((await status()).pid, "SIGKILL");
  await sleep(100);
  await ok("remove", current);
  assert.deepEqual(await readdir(history), []);
  assert.equal(await ok("list", "--all"), "");
});

test("part of an ID that fits several sessions is refused", async (t) => {
  const { root, ok, run } = await world(t);
  const history = join(root, "data/skeria/history");
  const ids = [
    "01a28f70-ba77-7243-9756-9e5906209225",
    "01a28f71-ba77-7243-9756-9e5a06209225",
  ];
  const started = "2026-01-01T00:00:00.000Z";
  for (const session of ids) {
    await mkdir(join(history, session), { recursive: true });
    const header = { format: "skeria-history", v: 1, session, started };
    await writeFile(
      join(history, session, "000000000001.jsonl"),
      `${JSON.stringify({ ...header, name: "demo" })}\n`,
    );
  }
  const choice =
    "06209225 +matches several sessions\\. Give more of the end of the ID, or all of it:\n" +
    ids.map((id) => ` +${id} {2}${started} {2}demo\n`).join("");
  const removal = await run("remove", "06209225");
  assert.equal(removal.code, 1);
  assert.match(
    removal.stderr,
    new RegExp(`^ske: nothing was removed:\n {2}${choice}$`),
  );
  const replay = await run("replay", "06209225");
  assert.equal(replay.code, 1);
  assert.match(replay.stderr, new RegExp(`^ske: ${choice}$`));
  assert.deepEqual((await readdir(history)).sort(), ids);

  assert.equal(await ok("replay", "5906209225"), "");
  assert.match(await ok("remove", "5906209225"), /^removed 06209225, /);
  assert.deepEqual(await readdir(history), [ids[1]]);
  assert.match(await ok("remove", "06209225"), /^removed 06209225, /);
});

test("prune lists what it would delete, and deletes only if told to", async (t) => {
  const { root, start, connection, status, ok, run } = await world(t);
  const history = join(root, "data/skeria/history");
  assert.equal(await ok("prune", "--keep", "0M"), "nothing to delete\n");
  const { session: current } = await start();
  (await connection()).write("Hello\r\n");
  while ((await status()).written < 2) await sleep(10);
  const old = [1, 2, 3].map(
    (day) => `0000000${day}-0000-7000-8000-00000000000${day}`,
  );
  for (const [index, session] of old.entries()) {
    const started = `2020-01-0${index + 1}T00:00:00.000Z`;
    const header = { format: "skeria-history", v: 1, session, started };
    const line = `${JSON.stringify({ ...header, name: "old" })}\n`;
    await mkdir(join(history, session));
    await writeFile(
      join(history, session, "000000000001.jsonl"),
      line.padEnd(500_000, " "),
    );
  }
  const everything = [...old, current].sort();
  const left = async () => (await readdir(history)).sort();

  for (const args of [[], ["--delete"], ["old", "--keep", "1G"]])
    assert.equal((await run("prune", ...args)).code, 64);
  assert.match((await run("prune")).stderr, /^ske: say which sessions to /);
  assert.match(
    await ok("prune", "--older-than", "1d"),
    /^(0000000[123] {2}2020-.* 500 KB {2}old\n){3}3 sessions, 1\.5 MB\. Nothing was deleted\. Add --delete to delete them\.\n$/,
  );
  assert.deepEqual(await left(), everything);

  assert.match(
    await ok("prune", "--keep", "1.1M", "--delete"),
    /^deleted 00000001 {2}2020-.*\n1 session, 500 KB deleted\n$/,
  );
  assert.deepEqual(await left(), everything.slice(1));
  // The running session is too large for the limit, and stays.
  assert.match(
    await ok("prune", "--keep", "0M"),
    /\n2 sessions, .*\nSessions being recorded are never deleted, so .*B would remain\.\n$/,
  );
  // Two at once share the work and do not fail on each other's behalf.
  await Promise.all([
    run("prune", "--older-than", "0d", "--delete"),
    run("prune", "--older-than", "0d", "--delete"),
  ]);
  assert.deepEqual(await left(), [current]);
  assert.match(await ok("replay", current), /\nHello\n/);
});

test("a session asked for by several removals goes once", async (t) => {
  const { root, start, connection, ok, run } = await world(t);
  const { session } = await start();
  (await connection()).resume();
  await ok("stop", "demo");
  const results = await Promise.all(
    Array.from({ length: 6 }, () => run("remove", session)),
  );
  assert.equal(results.filter(({ code }) => code === 0).length, 1);
  for (const { code, stderr } of results)
    if (code !== 0)
      assert.match(stderr, /no such session|being recorded or removed/);
  assert.deepEqual(await readdir(join(root, "data/skeria/history")), []);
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
  // Start with a legacy greeting, independent of the current service types.
  let greeting: object = {};
  const kernel = createServer((client) => {
    client.on("error", () => undefined);
    client.write(
      say({ type: "hello", session, name: "demo", latest: 1, ...greeting }),
    );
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
  assert.match(await ok("list", "--all"), / demo\n1 session, /);
  assert.match(await ok("list", "--all", "--json"), /"running":false\}\n$/);
  assert.equal(await ok("list"), "no current sessions\n");
  state = "connected";
  for (greeting of [
    {},
    { capabilities: { maximumRequestBytes: 65536, future: true } },
    { capabilities: { maximumRequestBytes: "invalid" } },
    { capabilities: null },
  ]) {
    assert.match(
      await ok("list", "--all"),
      / demo {2}\(running\)\n1 session, /,
    );
  }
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
    [
      "dance",
      /"dance" is not a command, a running session or a game in .*config\.toml/,
      64,
    ],
    ["start demo localhost", /expected NAME, or NAME HOST PORT/, 64],
    ["start demo localhost 99999", /port must be from 1 to 65535/, 64],
    ["start a/b localhost 4000", /cannot be a name/, 1],
    ["status demo --last 5", /status does not take --last/, 64],
    ["tail demo", /"demo" is not running/, 1],
    ["remove", /expected SESSION\.\.\./, 64],
    ["remove nothing", /nothing {2}no such session/, 1],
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
