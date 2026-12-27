import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { world } from "./world.ts";

test("directed and broadcast views bypass legacy watchers and disk replay", async (t) => {
  const { root, start, connection, ok } = await world(t);
  const { session } = await start();
  (await connection()).resume();
  async function peer() {
    const socket = createConnection(join(root, "run/skeria/demo.sock"));
    t.after(() => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    async function next(type: string) {
      const line = await lines.next();
      assert.ok(!line.done);
      const message = JSON.parse(line.value) as {
        type: string;
        seq: number;
        client: number;
        data: unknown;
        accepted?: number;
        skipped?: number;
        capabilities?: {
          ephemeralBroadcast?: true;
          directedEphemeral?: { maximumDataBytes: number };
        };
        event?: { text: string };
      };
      assert.equal(message.type, type, line.value);
      return message;
    }
    const hello = await next("hello");
    assert.equal(
      hello.capabilities?.directedEphemeral?.maximumDataBytes,
      131072,
    );
    assert.equal(hello.capabilities.ephemeralBroadcast, true);
    return {
      next,
      send: (fields: object) =>
        socket.write(JSON.stringify({ v: 1, id: "a", ...fields }) + "\n"),
    };
  }
  const reader = await peer(),
    legacy = await peer(),
    sender = await peer();
  reader.send({ op: "identify", name: "reader" });
  const to = (await reader.next("identified")).client;
  for (const p of [reader, legacy]) {
    p.send({
      op: "subscribe",
      kinds: ["message"],
      ...(p === reader && { ephemeral: true }),
    });
    await p.next("subscribed");
    await p.next("live");
    await p.next("recording");
  }
  const durable = async (text: string) => {
    sender.send({ op: "message", topic: "view", to: "broadcast", text });
    const { seq } = await sender.next("posted");
    for (const p of [reader, legacy])
      assert.equal((await p.next("event")).event?.text, text);
    return seq;
  };
  const before = await durable("first-marker");
  for (const revision of [1, 2, 3]) {
    const data = { revision, label: "disposable-marker" };
    sender.send({
      op: "message",
      topic: "view.grid",
      ephemeral: true,
      to,
      data,
    });
    await sender.next("queued");
    assert.deepEqual((await reader.next("ephemeral")).data, data);
  }
  const second = await peer();
  second.send({ op: "subscribe", ephemeral: true, topics: ["view"] });
  await second.next("subscribed");
  await second.next("live");
  await second.next("recording");
  const data = { label: "disposable-marker" };
  sender.send({
    op: "message",
    topic: "view.grid",
    to: "broadcast",
    ephemeral: true,
    data,
  });
  const ack = await sender.next("queued");
  assert.deepEqual([ack.accepted, ack.skipped], [2, 0]);
  for (const p of [reader, second])
    assert.deepEqual((await p.next("ephemeral")).data, data);
  assert.equal(await durable("last-marker"), before + 1);
  await ok("stop", "demo");
  const replay = await ok("replay", session, "--json");
  assert.match(replay, /first-marker/);
  assert.match(replay, /last-marker/);
  assert.doesNotMatch(replay, /disposable-marker|view\.grid/);
});
