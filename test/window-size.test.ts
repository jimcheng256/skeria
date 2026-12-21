import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { world } from "./world.ts";

const doNaws = Buffer.from([255, 253, 31]);

/** Every size that the game has been told, as "COLSxROWS". */
function sizesTold(socket: Socket) {
  let bytes = Buffer.alloc(0);
  socket.on("data", (part: Buffer) => {
    bytes = Buffer.concat([bytes, part]);
  });
  const sizes = () => {
    const found: string[] = [];
    for (let at = bytes.indexOf(Buffer.from([255, 250, 31])); at !== -1;) {
      const payload = bytes.subarray(at + 3, at + 7);
      found.push(`${payload.readUInt16BE(0)}x${payload.readUInt16BE(2)}`);
      at = bytes.indexOf(Buffer.from([255, 250, 31]), at + 1);
    }
    return found;
  };
  return {
    sizes,
    async until(wanted: readonly string[]) {
      for (let waited = 0; sizes().length < wanted.length; waited += 10) {
        assert.ok(waited < 5_000, `told ${sizes().join(" ")}`);
        await sleep(10);
      }
      assert.deepEqual(sizes(), wanted);
    },
  };
}

type Reply = Record<string, unknown>;

/** A client of the kernel that sends requests and reads their answers. */
async function client(root: string, name = "demo") {
  const socket = createConnection(join(root, "run/skeria", `${name}.sock`));
  socket.on("error", () => undefined);
  await new Promise((resolve) => socket.once("connect", resolve));
  const replies: Reply[] = [];
  let rest = "";
  socket.setEncoding("utf8").on("data", (text: string) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) replies.push(JSON.parse(line) as Reply);
  });
  let count = 0;
  return {
    async ask(op: string, fields: object = {}): Promise<Reply> {
      const id = `r${++count}`;
      socket.write(`${JSON.stringify({ v: 1, id, op, ...fields })}\n`);
      for (let waited = 0; ; waited += 10) {
        const reply = replies.find((it) => it["id"] === id);
        if (reply !== undefined) return reply;
        assert.ok(waited < 5_000, `no answer to ${op}`);
        await sleep(10);
      }
    },
    leave: () => socket.destroy(),
  };
}

test("by default the size is fixed, and a lent size changes nothing", async (t) => {
  const it = await world(t);
  await it.start();
  const game = await it.connection();
  const told = sizesTold(game);
  game.write(doNaws);
  await told.until(["100x24"]);
  const one = await client(it.root);
  assert.equal(
    (await one.ask("acquire", { takeover: false }))["type"],
    "acquired",
  );
  const resized = await one.ask("resize", { columns: 80, rows: 30 });
  assert.deepEqual(resized, {
    v: 1,
    type: "resized",
    id: "r2",
    applied: false,
  });
  await sleep(500);
  assert.deepEqual(told.sizes(), ["100x24"]);
  const { window } = (await it.status()) as unknown as {
    window: Record<string, unknown>;
  };
  assert.deepEqual(window, {
    columns: 100,
    rows: 24,
    follow: false,
    presetColumns: 100,
    presetRows: 24,
  });
  one.leave();
});

test("under follow, the client in control decides, and each size is recorded", async (t) => {
  const it = await world(t);
  const ready = JSON.parse(
    await it.ok(
      "start",
      "demo",
      "127.0.0.1",
      it.port,
      "--size",
      "80x30",
      "--follow",
      "--json",
    ),
  ) as { pid: number; session: string };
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
  await told.until(["80x30"]);

  const [one, two] = [await client(it.root), await client(it.root)];
  await one.ask("acquire", { takeover: false });
  // A burst sends only the last, and a watcher's size waits.
  for (const columns of [100, 110, 120])
    assert.equal(
      (await one.ask("resize", { columns, rows: 40 }))["applied"],
      true,
    );
  assert.equal(
    (await two.ask("resize", { columns: 30, rows: 5 }))["applied"],
    false,
  );
  await told.until(["80x30", "120x40"]);
  // Taking control applies the new holder's size, raised to the floor.
  await two.ask("acquire", { takeover: true });
  await told.until(["80x30", "120x40", "40x10"]);
  // Leaving restores the preset.
  two.leave();
  await told.until(["80x30", "120x40", "40x10", "80x30"]);
  one.leave();

  await it.ok("stop", "demo");
  const events = (await it.ok("replay", ready.session, "--json"))
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { event: Reply }).event)
    .filter((event) => event["kind"] === "window")
    .map(
      ({ columns, rows, lent }) =>
        `${String(columns)}x${String(rows)}${lent === true ? " lent" : ""}`,
    );
  assert.deepEqual(events, ["80x30", "120x40 lent", "40x10 lent", "80x30"]);
});

test("a game's window comes from the file, and --size and --follow override it", async (t) => {
  const it = await world(t);
  const folder = join(it.root, "config", "skeria");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "config.toml"),
    `[defaults]\nwindow = "90x30"\n\n[games.mud]\nhost = "127.0.0.1"\nport = ${it.port}\nwindow = "follow"\n`,
  );
  const cases = [
    [["mud"], "90x30 90x30 follow"],
    [["mud", "--size", "70x20"], "70x20 70x20"],
    [["mud", "--size", "70x20", "--follow"], "70x20 70x20 follow"],
    [["mud", "127.0.0.1", it.port], "90x30 90x30"],
    [["mud", "127.0.0.1", it.port, "--follow"], "90x30 90x30 follow"],
  ] as const;
  for (const [words, wanted] of cases) {
    const { pid } = JSON.parse(await it.ok("start", ...words, "--json")) as {
      pid: number;
    };
    t.after(() => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has stopped.
      }
    });
    const { window } = (await it.status("mud")) as unknown as {
      window: Record<string, number | boolean>;
    };
    const { columns, rows, presetColumns, presetRows, follow } = window;
    assert.equal(
      `${String(columns)}x${String(rows)} ${String(presetColumns)}x${String(presetRows)}${follow === true ? " follow" : ""}`,
      wanted,
      words.join(" "),
    );
    await it.ok("stop", "mud");
  }
});

test("a size that is not one is a usage error", async (t) => {
  const it = await world(t);
  for (const size of ["80", "0x24", "80x", "65536x1", "80x24x1", "-80x24"]) {
    const result = await it.run(
      "start",
      "demo",
      "127.0.0.1",
      it.port,
      `--size=${size}`,
    );
    assert.equal(result.code, 64, size);
    assert.match(result.stderr, /--size must be columns by rows/, size);
  }
  const serve = await it.run(
    "serve",
    "demo",
    "127.0.0.1",
    it.port,
    "--size",
    "x",
  );
  assert.equal(serve.code, 64);
  const play = await it.run("play", "demo", "--follow");
  assert.equal(play.code, 64);
});

test("a game given in full starts even if the file cannot be read", async (t) => {
  const it = await world(t);
  const folder = join(it.root, "config", "skeria");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "config.toml"), "[defaults]\nwindow = 80x24\n");
  const result = await it.run("start", "demo", "127.0.0.1", it.port, "--json");
  assert.equal(result.code, 0, result.stderr);
  const { pid } = JSON.parse(result.stdout) as { pid: number };
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has stopped.
    }
  });
  assert.match(
    result.stderr,
    /config\.toml: line 2, column \d+: .*\. The game is told 100x24\n$/,
  );
  // A size of its own needs no file at all.
  await it.ok("stop", "demo");
  const sized = await it.run(
    "start",
    "demo",
    "127.0.0.1",
    it.port,
    "--size=90x20",
  );
  assert.deepEqual([sized.code, sized.stderr], [0, ""]);
  assert.equal((await it.status()).pid > 0, true);
  await it.ok("stop", "demo");
});
