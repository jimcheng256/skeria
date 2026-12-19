import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { probe, run } from "./packaged.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function ended(pid: number): Promise<void> {
  for (let waited = 0; alive(pid); waited += 20) {
    assert.ok(waited < 5_000, `process ${pid} did not end`);
    await sleep(20);
  }
}

interface Ready {
  pid: number;
  endpoint: string;
}

/** A private directory whose probes are stopped when the test ends. */
async function workspace(t: TestContext) {
  // Under /tmp to keep the socket path short.
  const dir = await mkdtemp("/tmp/skeria-test-");
  const pids: number[] = [];
  t.after(async () => {
    for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL");
    await rm(dir, { recursive: true, force: true });
  });
  const track = (line: string): Ready => {
    const ready = JSON.parse(line) as Ready;
    pids.push(ready.pid);
    return ready;
  };
  return {
    dir,
    track,
    start: () => run(probe, ["start", "--dir", dir]),
    ping: () => run(probe, ["ping", "--dir", dir]),
    log: () => readFile(join(dir, "probe.log"), "utf8"),
  };
}

/** Run an expect(1) script, which gives its child a real terminal. */
async function terminal(script: string): Promise<string> {
  const result = await run("/usr/bin/expect", ["-c", script]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const line = /\{"state":"ready".*\}/.exec(result.stdout)?.[0];
  assert.ok(line, result.stdout);
  return line;
}

test("a detached probe survives closing its terminal", async (t) => {
  const { dir, track, ping, log } = await workspace(t);
  const { pid } = track(
    await terminal(`
      set timeout 10
      spawn /bin/sh
      send "exec 9>${dir}/inherited; ${probe} start --dir ${dir}\\r"
      expect -re {"state":"ready"[^\\n]*\\n} {} timeout { exit 1 }
      close
      wait
    `),
  );
  await sleep(300);
  assert.equal((await ping()).stdout, "ping\n");

  const { stdout } = await run("/bin/ps", ["-o", "tty=,pgid=", "-p", `${pid}`]);
  assert.deepEqual(stdout.trim().split(/\s+/), ["??", `${pid}`]);

  const files = await run("/usr/sbin/lsof", ["-p", `${pid}`, "-Fn"]);
  assert.ok(files.stdout.includes(`${dir}/lock`), "lsof shows no files");
  assert.ok(!files.stdout.includes(`${dir}/inherited`), files.stdout);

  process.kill(pid, "SIGTERM");
  await ended(pid);
  assert.match(await log(), /received SIGTERM\n.* stopped\n$/);
  await assert.rejects(stat(join(dir, "endpoint")), { code: "ENOENT" });
});

test("a foreground probe stops cleanly when its terminal closes", async (t) => {
  const { dir, track, log } = await workspace(t);
  const { pid } = track(
    await terminal(`
      set timeout 10
      spawn ${probe} serve --dir ${dir}
      expect -re {"state":"ready"[^\\n]*\\n} {} timeout { exit 1 }
      close
      wait
    `),
  );
  await ended(pid);
  assert.match(await log(), /received SIGHUP\n.* stopped\n$/);
});

test("a supervised foreground probe stops on SIGTERM with status 0", async (t) => {
  const { dir, track } = await workspace(t);
  const child = spawn(probe, ["serve", "--dir", dir], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = new Promise((done) => child.once("exit", done));
  const line = await new Promise<string>((done) => {
    child.stdout.once("data", (bytes: Buffer) => {
      done(bytes.toString());
    });
  });
  track(line);
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
});

test("a duplicate start fails and leaves the first probe running", async (t) => {
  const { track, start, ping } = await workspace(t);
  track((await start()).stdout);
  const second = await start();
  assert.equal(second.code, 1);
  assert.match(second.stderr, /already running/);
  assert.equal((await ping()).stdout, "ping\n");
});

test("only one of several concurrent starts wins", async (t) => {
  const { track, start, ping } = await workspace(t);
  const results = await Promise.all(Array.from({ length: 8 }, start));
  const winners = results.filter(({ code }) => code === 0);
  for (const { stdout } of winners) track(stdout);
  assert.equal(winners.length, 1);
  assert.equal((await ping()).stdout, "ping\n");
});

test("a start replaces the endpoint left by a killed probe", async (t) => {
  const { dir, track, start, ping } = await workspace(t);
  const first = track((await start()).stdout);
  process.kill(first.pid, "SIGKILL");
  await ended(first.pid);
  assert.ok((await stat(join(dir, "endpoint"))).isSocket());
  const second = await start();
  assert.equal(second.code, 0, second.stderr);
  assert.notEqual(track(second.stdout).pid, first.pid);
  assert.equal((await ping()).stdout, "ping\n");
});

test("the endpoint and its files are private to the user", async (t) => {
  const { dir, track, start } = await workspace(t);
  const { endpoint } = track((await start()).stdout);
  for (const path of [endpoint, join(dir, "lock"), join(dir, "probe.log")])
    assert.equal((await stat(path)).mode & 0o077, 0, path);
});

test("a startup failure is reported to the caller", async () => {
  const result = await run(probe, ["start", "--dir", "/dev/null/nowhere"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /ENOTDIR|EEXIST/);
});
