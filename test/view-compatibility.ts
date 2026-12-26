// Opt-in cross-version check. Set SKERIA_BASELINE to a built checkpoint A checkout.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { PretendTerminal } from "./pretend-terminal.ts";
import { relay } from "./socket-relay.ts";
import { world, ske, collect } from "./world.ts";

const baseline = process.env["SKERIA_BASELINE"];
if (!baseline)
  throw new Error("Set SKERIA_BASELINE to the checkpoint A directory");
const oldRoot = resolve(baseline);
const old = resolve(oldRoot, "dist/ske");
const current = resolve(import.meta.dirname, "..");
const execute = promisify(execFile);

// Fail if either checkout still has a binary from a previous revision.
for (const [root, binary] of [
  [oldRoot, old],
  [current, ske],
] as const) {
  const revision = (
    await execute("git", ["-C", root, "rev-parse", "--short", "HEAD"])
  ).stdout.trim();
  const version = (await execute(binary, ["version"])).stdout.trim();
  assert.ok(
    version.endsWith(`(${revision})`),
    `Rebuild ${binary} at ${revision}, got ${version}`,
  );
  if (root === oldRoot)
    assert.ok(revision.startsWith("97d995b"), "Expected checkpoint A");
  console.log(version);
}

for (const legacy of [true, false]) {
  const program = legacy ? old : ske;
  const other = legacy ? ske : old;
  test(
    `opposite CLI and examples with ${legacy ? "baseline" : "candidate"} kernel`,
    { timeout: 30000 },
    async (t) => {
      const { root, start, connection, env, ok, status } = await world(
        t,
        program,
      );
      const { session } = await start();
      const game = await connection();
      const upstream: Buffer[] = [];
      game.on("data", (data: Buffer) => upstream.push(data));
      const path = join(root, "run/skeria/demo.sock");
      const cli = async (...args: string[]) =>
        (await execute(other, args, { env, timeout: 5000 })).stdout;
      assert.equal(
        (
          JSON.parse(await cli("status", "demo", "--json")) as {
            session: string;
          }
        ).session,
        session,
      );
      const before = await status();
      if (legacy) {
        for (const file of ["view-client.ts", "view-publisher.ts"]) {
          await assert.rejects(
            execute(process.execPath, [join(current, "examples", file), path], {
              timeout: 5000,
            }),
            /requires directed and broadcast ephemeral delivery/,
          );
        }
        await assert.rejects(
          execute(
            process.execPath,
            [join(current, "examples/drive-client.ts"), path],
            { timeout: 5000 },
          ),
          /requires expectedGrant support/,
        );
        const after = await status();
        assert.equal(after.latest, before.latest);
        assert.deepEqual(after.connected, before.connected);
      }
      // Drive the opposite generation's durable example on the same socket.
      const child = spawn(process.execPath, [
        join(legacy ? current : oldRoot, "examples/message-client.ts"),
        path,
        "fixture",
      ]);
      t.after(() => child.kill("SIGKILL"));
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (part: string) => {
        output += part;
      });
      async function waitFor(text: string) {
        const deadline = Date.now() + 5000;
        while (!output.includes(text)) {
          assert.ok(child.exitCode === null && Date.now() < deadline, output);
          await sleep(10);
        }
      }
      await waitFor("Live. Commands:");
      child.stdin.write("broadcast fixture.test durable-marker\n");
      await waitFor("Posted #");
      const exit = once(child, "exit");
      child.stdin.write("quit\n");
      assert.deepEqual(await exit, [0, null]);
      assert.equal(Buffer.concat(upstream).length, 0);
      await ok("stop", "demo");
      const args = ["replay", session, "--json"];
      const recorded = await ok(...args);
      assert.match(recorded, /durable-marker/);
      assert.doesNotMatch(recorded, /demo\.snapshot|demo\.refresh/);
      assert.equal(await cli(...args), recorded);
    },
  );

  test(
    `opposite TUI rejoins ${legacy ? "baseline" : "candidate"} kernel without replaying an outstanding call`,
    { timeout: 30000 },
    async (t) => {
      const { root, env, start, connection, status, ok } = await world(
        t,
        program,
      );
      const { session } = await start();
      const game = await connection();
      const received = collect(game);
      const link = await relay(t, root);
      // The provider stays connected when the relay drops the calling TUI.
      const provider = createConnection(link.kernelPath);
      t.after(() => provider.destroy());
      provider.setTimeout(15000, () => provider.destroy());
      const lines = createInterface({ input: provider })[
        Symbol.asyncIterator
      ]();
      async function next(type: string) {
        const line = await lines.next();
        assert.ok(!line.done);
        const msg = JSON.parse(line.value) as {
          type: string;
          call: number;
          callerGrant?: number;
          client: { number: number };
          reason: string;
        };
        assert.equal(msg.type, type, line.value);
        return msg;
      }
      await next("hello");
      provider.write(
        JSON.stringify({
          v: 1,
          id: "offer",
          op: "offer-commands",
          commands: [{ name: "pending", description: "Wait for cancellation" }],
        }) + "\n",
      );
      await next("commands-offered");
      const screen = new PretendTerminal(t, root, env, [other, "play", "demo"]);
      await screen.ready("in control");
      game.write("before loss\r\n");
      await screen.until("before loss");
      screen.type("/pending\r");
      const original = await next("call");
      if (legacy) assert.equal(original.callerGrant, undefined);
      else assert.ok(original.callerGrant && original.callerGrant > 0);
      link.drop();
      const stopped = await next("call-stopped");
      assert.equal(stopped.call, original.call);
      assert.equal(stopped.reason, "cancelled");
      game.write("after loss\r\n");
      await screen.until("-- rejoined");
      await screen.until("in control");
      await screen.until("after loss");
      const now = await status();
      assert.equal(now.session, session);
      const owner = now.connected.find((c) => c.controlling);
      assert.ok(owner);
      assert.notEqual(owner.number, original.client.number);
      for (const text of ["before loss", "after loss"])
        assert.equal(
          [...screen.rows.values()].filter((row) => row === text).length,
          1,
        );
      screen.type("look\r");
      await received("look\r\n");
      screen.press("ctrl+c");
      assert.equal((await screen.left()).code, 0);
      await ok("stop", "demo");
      const journal = await ok("replay", session, "--json");
      assert.equal(journal.match(/"kind":"call"/g)?.length, 1);
      assert.equal(journal.match(/"kind":"call-ended"/g)?.length, 1);
      assert.equal(journal.match(/"kind":"input"/g)?.length, 1);
      assert.doesNotMatch(journal, /callerGrant/);
    },
  );
}
