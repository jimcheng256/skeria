import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";

async function walker(t: TestContext, capabilities: object) {
  const dir = await mkdtemp("/tmp/ske-walk-");
  const path = join(dir, "fixture.sock");
  const server = createServer();
  server.listen(path);
  await once(server, "listening");
  const connected = once(server, "connection");
  const child = spawn(process.execPath, [
    join(import.meta.dirname, "../examples/drive-client.ts"),
    path,
  ]);
  const exit = once(child, "exit");
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    errors += text;
  });
  t.after(async () => {
    child.kill("SIGKILL");
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const [socket] = (await connected) as [Socket];
  t.after(() => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  function send(fields: object) {
    socket.write(JSON.stringify({ v: 1, ...fields }) + "\n");
  }
  async function next(op: string) {
    const line = await lines.next();
    assert.ok(!line.done);
    const request = JSON.parse(line.value) as {
      op: string;
      id: string;
      grant: number;
      outcome: string;
    };
    assert.equal(request.op, op, line.value);
    return request;
  }
  send({
    type: "hello",
    capabilities,
    name: "demo",
    session: "fixture",
    latest: 0,
  });
  return { send, next, lines, exit, errors: () => errors };
}

test(
  "walker declines legacy or malformed support before writing",
  { timeout: 10000 },
  async (t) => {
    for (const caps of [{}, { expectedGrant: 1 }]) {
      const w = await walker(t, caps);
      assert.equal((await w.lines.next()).done, true);
      await w.exit;
      assert.match(w.errors(), /requires expectedGrant/);
    }
  },
);

test(
  "walker refuses a missing grant and releases a late grant without sending",
  { timeout: 10000 },
  async (t) => {
    const w = await walker(t, { expectedGrant: true });
    await w.next("identify");
    await w.next("offer-commands");
    const call = {
      type: "call",
      client: { number: 3 },
      command: "walk",
      arguments: { commands: "north" },
    };
    w.send({ ...call, call: 7 });
    assert.equal((await w.next("reply")).outcome, "failed");
    w.send({ ...call, call: 8, callerGrant: 4 });
    const acquire = await w.next("acquire");
    assert.deepEqual(acquire, {
      v: 1,
      id: acquire.id,
      op: "acquire",
      takeover: true,
      expectedGrant: 4,
    });
    w.send({ type: "call-stopped", call: 8, reason: "cancelled" });
    w.send({
      type: "acquired",
      id: acquire.id,
      grant: 5,
      generation: 1,
      client: 4,
    });
    assert.equal((await w.next("release")).grant, 5);
    w.send({ ...call, call: 9, callerGrant: 6 });
    const retry = await w.next("acquire");
    w.send({
      type: "error",
      id: retry.id,
      code: "grant-changed",
      message: "changed",
    });
    assert.equal((await w.next("reply")).outcome, "failed");
    w.send({ type: "bye" });
    assert.equal((await w.lines.next()).done, true);
  },
);

test(
  "cancellation while awaiting reply acceptance ends the activity before any input",
  { timeout: 10000 },
  async (t) => {
    const w = await walker(t, { expectedGrant: true });
    await w.next("identify");
    await w.next("offer-commands");
    w.send({
      type: "call",
      call: 7,
      client: { number: 3 },
      command: "walk",
      arguments: { commands: "north" },
      callerGrant: 1,
    });
    w.send({
      type: "acquired",
      id: (await w.next("acquire")).id,
      grant: 2,
      generation: 1,
      client: 4,
    });
    w.send({
      type: "activity-started",
      id: (await w.next("start-activity")).id,
      activity: 9,
    });
    const reply = await w.next("reply");
    w.send({ type: "call-stopped", call: 7, reason: "cancelled" });
    w.send({
      type: "error",
      id: reply.id,
      code: "unknown-call",
      message: "cancelled",
    });
    assert.equal((await w.next("release")).grant, 2);
    await w.next("end-activity");
    w.send({ type: "bye" });
    assert.equal((await w.lines.next()).done, true);
  },
);
