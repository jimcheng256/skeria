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

for (const mode of [
  "broadcast",
  "directed",
  "example broadcast",
  "example directed",
])
  test(
    `SIGSTOP applies backpressure to ${mode} updates and SIGCONT allows refresh`,
    { timeout: 20000 },
    async (t) => {
      const { root, start, connection } = await world(t);
      await start();
      (await connection()).resume();
      const path = join(root, "run/skeria/demo.sock");
      async function peer(topic: string) {
        const socket = createConnection(path);
        t.after(() => socket.destroy());
        socket.setTimeout(10000, () => socket.destroy());
        const lines = createInterface({ input: socket })[
          Symbol.asyncIterator
        ]();
        async function next(...types: string[]) {
          const line = await lines.next();
          assert.ok(!line.done);
          const msg = JSON.parse(line.value) as {
            type: string;
            code: string;
            accepted: number;
            skipped: number;
            client: { number: number };
            data: { revision: number; request: string };
          };
          assert.ok(types.includes(msg.type), msg.type);
          return msg;
        }
        const send = (fields: object) =>
          socket.write(JSON.stringify({ v: 1, id: "a", ...fields }) + "\n");
        await next("hello");
        send({
          op: "subscribe",
          topics: [topic],
          kinds: ["message"],
          ephemeral: true,
        });
        await next("subscribed");
        await next("live");
        await next("recording");
        return { send, next };
      }
      const example = mode.startsWith("example");
      const topic = example ? "demo.snapshot.fixture" : "view.update";
      const publisher = await peer(example ? "demo.refresh" : "refresh"),
        healthy = await peer(topic);
      if (example) {
        publisher.send({
          op: "advertise-topics",
          topics: { message: [topic] },
        });
        await publisher.next("topics-advertised");
      }
      const child = spawn(
        process.execPath,
        example
          ? [
              join(import.meta.dirname, "../examples/view-client.ts"),
              path,
              "500",
            ]
          : [join(import.meta.dirname, "stoppable-reader.ts"), path],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const exited = once(child, "exit");
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await exited;
      });
      const output = createInterface({ input: child.stdout })[
        Symbol.asyncIterator
      ]();
      async function until(text: string) {
        const seen: string[] = [];
        for (;;) {
          const line = await output.next();
          assert.ok(!line.done);
          seen.push(line.value);
          if (line.value === text) return seen;
        }
      }
      const frame = (revision: number) => ({
        publisher: "fixture",
        view: "counter",
        revision,
        data: revision,
        pad: "x".repeat(16000),
      });
      async function startExample() {
        const initial = await publisher.next("ephemeral");
        const to = initial.client.number;
        publisher.send({
          op: "message",
          ephemeral: true,
          to,
          topic,
          data: { ...frame(0), request: initial.data.request },
        });
        await publisher.next("queued");
        await until("Value 0");
        return to;
      }
      const target = example
        ? await startExample()
        : Number((await output.next()).value);
      assert.ok(target > 0);
      assert.ok(child.pid);
      let revision = 0,
        accepted = 0;
      try {
        assert.ok(child.kill("SIGSTOP"));
        const deadline = Date.now() + 3000;
        for (;;) {
          const { stdout } = await promisify(execFile)("/bin/ps", [
            "-o",
            "state=",
            "-p",
            String(child.pid),
          ]);
          if (stdout.trim().startsWith("T")) break;
          assert.ok(Date.now() < deadline, "receiver did not stop");
          await sleep(10);
        }
        const update = (to: number | "broadcast") =>
          publisher.send({
            op: "message",
            ephemeral: true,
            to,
            topic,
            data: frame(revision),
          });
        let consecutive = 0;
        while (consecutive < 8) {
          assert.ok(++revision <= 512, "receiver queue did not fill");
          const broadcast = mode.endsWith("broadcast");
          update(broadcast ? "broadcast" : target);
          const ack = await publisher.next("queued", "error");
          if (broadcast) {
            assert.equal(ack.accepted + ack.skipped, 2);
            assert.equal(
              (await healthy.next("ephemeral")).data.revision,
              revision,
            );
          } else if (ack.type === "error") assert.equal(ack.code, "backlog");
          if (ack.type === "error" || ack.skipped === 1) consecutive++;
          else {
            accepted++;
            consecutive = 0;
          }
        }
        assert.ok(accepted > 0);
        // The same full receiver rejects a directed write while the other
        // subscriber still receives the final broadcast.
        revision++;
        update(target);
        assert.equal((await publisher.next("error")).code, "backlog");
        revision++;
        update("broadcast");
        const final = await publisher.next("queued");
        assert.deepEqual([final.accepted, final.skipped], [1, 1]);
        assert.equal((await healthy.next("ephemeral")).data.revision, revision);
      } finally {
        child.kill("SIGCONT");
      }
      // No more broadcasts. Only the receiver can initiate recovery.
      const request = await publisher.next("ephemeral");
      assert.equal(request.client.number, target);
      if (example) {
        // Drop the first periodic refresh as well. The next request must
        // repair the missed final broadcast without a new publication.
        const drained = await until("Stale");
        const draws = drained.filter((line) => line.startsWith("Value "));
        if (mode === "example directed") assert.deepEqual(draws, []);
        const retry = await publisher.next("ephemeral");
        assert.equal(retry.client.number, target);
        assert.notEqual(retry.data.request, request.data.request);
        publisher.send({
          op: "message",
          ephemeral: true,
          to: target,
          topic,
          data: { ...frame(revision), request: retry.data.request },
        });
        await publisher.next("queued");
        const recovered = await until(`Value ${revision}`);
        assert.ok(recovered.includes("Current"));
        t.diagnostic(
          `${accepted} accepted, ${draws.length} backlog draws, recovered to ${revision}`,
        );
        return;
      }
      const stale = request.data.revision;
      assert.ok(stale > 0 && stale < revision);
      publisher.send({
        op: "message",
        ephemeral: true,
        to: request.client.number,
        topic: "view.snapshot",
        data: { revision, pad: "x".repeat(16000) },
      });
      await publisher.next("queued");
      assert.equal((await output.next()).value, String(revision));
      t.diagnostic(
        `healthy reached ${revision}, stopped reader accepted ${accepted}, refreshed from ${stale} to ${revision}`,
      );
    },
  );
