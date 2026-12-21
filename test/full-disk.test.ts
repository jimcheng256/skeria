import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { describe, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { world } from "./world.ts";

const hdiutil = (...args: string[]) =>
  promisify(execFile)("/usr/bin/hdiutil", args);

/** A small disk of its own, which can really be filled. */
async function disk(t: TestContext) {
  const root = await mkdtemp("/tmp/skeria-disk-");
  const path = `${root}/disk`;
  const image = `${root}/disk.dmg`;
  const filler = `${path}/filler`;
  await mkdir(path);
  const format = ["-size", "40m", "-fs", "HFS+", "-volname", "skeria-test"];
  await hdiutil("create", "-quiet", ...format, image);
  await hdiutil("attach", "-quiet", "-nobrowse", "-mountpoint", path, image);
  // This runs after the world has stopped its kernels.
  t.after(async () => {
    await hdiutil("detach", "-quiet", "-force", path);
    await rm(root, { recursive: true });
  });
  return {
    path,
    async fill() {
      const file = await open(filler, "a");
      // Ever smaller pieces, until not even one byte fits.
      for (const size of [1 << 20, 1 << 12, 1]) {
        const bytes = Buffer.alloc(size, 1);
        try {
          for (;;) await file.write(bytes);
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, "ENOSPC");
        }
      }
      await file.close();
    },
    free: () => rm(filler),
  };
}

const notSaved = "-- history is not being saved: ENOSPC: no space left";
const lines = (from: number, to: number, padding = "") => {
  let text = "";
  for (let line = from; line <= to; line++)
    text += `line ${line}${padding}\r\n`;
  return text;
};

void describe("on a full disk", { concurrency: true }, () => {
  test("a session can start, and is saved once there is room", async (t) => {
    const { ok, port, connection, follow } = await world(t);
    const full = await disk(t);
    const history = ["--history", `${full.path}/new/history`];
    await full.fill();
    const started = await ok("start", "demo", "127.0.0.1", port, ...history);
    const session = /session (.*)\n/.exec(started)?.[1] ?? "";
    const tail = follow("tail", "demo", "--after", "0");
    await tail.until(notSaved);
    (await connection()).write(lines(1, 500));
    await tail.until("line 500\n");
    assert.match(
      await ok("status", "demo"),
      /history +NOT being saved: ENOSPC: no space left/,
    );

    await full.free();
    await tail.until("-- history is being saved again; 0 events lost");
    assert.equal(await ok("stop", "demo"), 'stopped "demo"\n');
    const replayed = (await ok("replay", session, ...history)).split("\n");
    assert.equal(replayed.length, 503);
    assert.equal(replayed[500], "line 500");
    assert.match(replayed[501] ?? "", /^-- disconnected /);
  });

  test("what no longer fits in memory becomes a marked gap", async (t) => {
    const { ok, port, connection, follow } = await world(t);
    const full = await disk(t);
    const history = ["--history", `${full.path}/history`];
    const started = await ok("start", "demo", "127.0.0.1", port, ...history);
    const session = /session (.*)\n/.exec(started)?.[1] ?? "";
    const socket = await connection();
    const tail = follow("tail", "demo", "--after", "0");
    socket.write(lines(1, 10));
    await tail.until("line 10\n");
    await full.fill();
    socket.write(lines(11, 40_000, " ".repeat(200)));
    await tail.until("line 40000 ");
    await tail.until(notSaved);
    await full.free();
    await tail.until("-- history is being saved again; ");
    const lost = Number(/again; (\d+) events lost/.exec(tail.output())?.[1]);
    assert.ok(lost > 0, "the test must lose some");
    socket.write("The end\r\n");
    await tail.until("The end\n");
    assert.equal(await ok("stop", "demo"), 'stopped "demo"\n');

    const replayed = await ok("replay", session, ...history);
    const gaps = [
      ...replayed.matchAll(
        /-- events (\d+) to (\d+) are missing \(not-recorded\)/g,
      ),
    ];
    const missing = gaps.reduce(
      (sum, [, from, to]) => sum + Number(to) - Number(from) + 1,
      0,
    );
    assert.equal(missing, lost);
    const kept = replayed.match(/^line /gm)?.length ?? 0;
    assert.equal(kept + missing, 40_000);
    assert.match(replayed, /\nThe end\n-- disconnected .*\n$/);
  });

  test("an end that cannot be saved is reported", async (t) => {
    const { ok, port, connection, follow } = await world(t);
    const full = await disk(t);
    const history = ["--history", `${full.path}/history`];
    const started = await ok("start", "demo", "127.0.0.1", port, ...history);
    const session = /session (.*)\n/.exec(started)?.[1] ?? "";
    const socket = await connection();
    const tail = follow("tail", "demo", "--after", "0");
    socket.write(lines(1, 10));
    await tail.until("line 10\n");
    await full.fill();
    socket.write(lines(11, 3_000));
    await tail.until("line 3000\n");
    await tail.until(notSaved);

    const stopped = await ok("stop", "demo");
    const unsaved = Number(
      /^stopped "demo", but its last (\d+) events could not be saved\n$/.exec(
        stopped,
      )?.[1],
    );
    await tail.until(
      `-- the session has ended, but its last ${unsaved} events could not be saved\n`,
    );
    const replayed = await ok("replay", session, ...history);
    const saved = await ok("replay", session, ...history, "--json");
    const kept = saved.match(/"type":"event"/g)?.length ?? 0;
    // The lines, both upstream connection events, and the tail's identification and departure.
    assert.equal(kept + unsaved, 3_004);
    assert.match(
      replayed,
      /\nline \d+\n-- the saved history ends here, before the session did\n$/,
    );
    // Room can be made even when there is none.
    await ok("prune", "--keep", "0M", "--delete", ...history);
    assert.equal(await ok("list", "--all", ...history), "");
  });

  test("a full disk for sockets and logs stops only new sessions", async (t) => {
    const { env, run, ok, start, connection, follow } = await world(t);
    const full = await disk(t);
    env.XDG_STATE_HOME = `${full.path}/state`;
    env.XDG_RUNTIME_DIR = `${full.path}/run`;
    await full.fill();
    const refused = await run("start", "demo", "127.0.0.1", "1");
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^ske: ENOSPC: no space left on device\n$/);
    await full.free();

    await start();
    await full.fill();
    const tail = follow("tail", "demo");
    (await connection()).write(lines(1, 10));
    await tail.until("line 10\n");
    assert.equal(await ok("stop", "demo"), 'stopped "demo"\n');
  });
});
