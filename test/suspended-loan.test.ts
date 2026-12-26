import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { world } from "./world.ts";
function peer(input: NodeJS.ReadableStream, output: NodeJS.WritableStream) {
  const lines = createInterface({ input })[Symbol.asyncIterator]();
  return {
    send(fields: object) {
      output.write(JSON.stringify({ v: 1, id: "a", ...fields }) + "\n");
    },
    async next(type: string) {
      const line = await lines.next();
      assert.ok(!line.done);
      const m = JSON.parse(line.value) as {
        type: string;
        grant: number;
        callerGrant: number;
        client: number;
        call: number;
        activity: number;
        code: string;
        reason: string;
      };
      assert.equal(m.type, type, line.value.slice(0, 150));
      return m;
    },
  };
}
for (const lease of [false, true])
  test(
    lease
      ? "a suspended borrower expires without cooperation"
      : "a suspended borrower cannot prevent takeover or use its old grant",
    { timeout: 30000 },
    async (t) => {
      const { root, start, connection } = await world(t);
      await start();
      (await connection()).resume();
      const path = join(root, "run/skeria/demo.sock");
      const socket = createConnection(path);
      t.after(() => socket.destroy());
      const player = peer(socket, socket);
      const child = spawn(
        process.execPath,
        [join(import.meta.dirname, "loan-peer.ts"), path],
        { stdio: ["pipe", "pipe", "inherit"] },
      );
      const exit = once(child, "exit");
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await exit;
      });
      const provider = peer(child.stdout, child.stdin);
      await player.next("hello");
      await provider.next("hello");
      player.send({ op: "acquire" });
      const first = await player.next("acquired");
      provider.send({
        op: "offer-commands",
        commands: [{ name: "explore", description: "Fixture", mode: "task" }],
      });
      const { client } = await provider.next("commands-offered");
      player.send({ op: "call", to: client, command: "explore" });
      await player.next("called");
      const { call, callerGrant } = await provider.next("call");
      assert.equal(callerGrant, first.grant);
      provider.send({
        op: "acquire",
        takeover: true,
        expectedGrant: callerGrant,
        ...(lease && { lease }),
      });
      const { grant } = await provider.next("acquired");
      await player.next("revoked");
      provider.send({
        op: "start-activity",
        type: "route",
        status: { title: "Fixture", state: "running" },
        causedBy: call,
      });
      const { activity } = await provider.next("activity-started");
      provider.send({ op: "reply", call, outcome: "done", text: "ok" });
      await provider.next("call-updated");
      await player.next("call-ended");
      assert.ok(child.kill("SIGSTOP"));
      const deadline = Date.now() + 3000;
      while (
        !(
          await promisify(execFile)("/bin/ps", [
            "-o",
            "state=",
            "-p",
            String(child.pid),
          ])
        ).stdout
          .trim()
          .startsWith("T")
      ) {
        assert.ok(Date.now() < deadline);
        await sleep(10);
      }
      try {
        player.send({ op: "stop-activity", activity });
        await player.next("activity-updated");
        player.send({ op: "acquire" });
        assert.equal((await player.next("error")).code, "control-held");
        if (lease) await sleep(10500);
        player.send({ op: "acquire", takeover: !lease });
        const mine = await player.next("acquired");
        player.send({ op: "send", grant: mine.grant, text: "mine" });
        await player.next("accepted");
        await player.next("settled");
      } finally {
        child.kill("SIGCONT");
      }
      await provider.next("activity-stop");
      if (lease) await provider.next("challenge");
      assert.equal(
        (await provider.next("revoked")).reason,
        lease ? "lease-expired" : "takeover",
      );
      provider.send({ op: "send", grant, text: "late" });
      assert.equal((await provider.next("error")).code, "not-in-control");
    },
  );
