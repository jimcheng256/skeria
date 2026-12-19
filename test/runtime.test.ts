import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { probe, run } from "./packaged.ts";

test("the runtime checks pass in the packaged executable", async () => {
  const result = await run(probe, ["checks"]);
  assert.equal(result.code, 0, result.stdout);
});

test("console output to a full pipe stalls the event loop", async () => {
  // Records why the kernel must log to a file. A failure here is good news.
  const child = spawn(probe, ["flood"], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (bytes: Buffer) => (stderr += bytes.toString()));
  const exited = new Promise((done) => child.once("close", done));
  await sleep(1_000);
  child.stdout.resume();
  await exited;
  const { stalledMs } = JSON.parse(stderr) as { stalledMs: number };
  assert.ok(stalledMs > 500, `stalled for ${stalledMs} ms`);
});
