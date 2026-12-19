import { LiveSession } from "../../src/kernel/live-session.ts";
import {
  encodeMessage,
  maximumRequestBytes,
  parseObject,
  type Message,
} from "../../src/service/messages.ts";
import {
  farewellMilliseconds,
  maximumClients,
  Service,
} from "../../src/service/server.ts";
import { splitLines } from "../../src/split-lines.ts";
import { JsonlStore } from "../../src/storage/jsonl.ts";
import { ManualClock } from "./manual-clock.ts";
import { MemoryFiles } from "./memory-files.ts";
import { scriptedDial } from "./scripted-dial.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const id = "01985f00-0000-7000-8000-000000000002";
const earlier = "01985f00-0000-7000-8000-000000000001";
const started = "2026-01-01T00:00:00.000Z";
const encoder = new TextEncoder();

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 2));

interface PendingWrite {
  readonly bytes: Uint8Array;
  readonly done: PromiseWithResolvers<undefined>;
}

/** A connection on which the kernel waits for every write to be read. */
class TestClient {
  readonly #toKernel = new TransformStream<Uint8Array, Uint8Array>();
  readonly #writer = this.#toKernel.writable.getWriter();
  readonly #lines = splitLines(this.#received());
  #pending: PendingWrite | undefined;
  #arrived = Promise.withResolvers<undefined>();
  closed = false;

  constructor(service: Service) {
    this.#writer.closed.catch(() => undefined);
    service.accept({
      readable: this.#toKernel.readable,
      writable: new WritableStream({
        write: async (bytes) => {
          if (this.closed) throw new Error("closed");
          this.#pending = { bytes, done: Promise.withResolvers<undefined>() };
          this.#arrived.resolve(undefined);
          await this.#pending.done.promise;
        },
      }),
      // As a socket does, this releases blocked reads and writes.
      close: () => {
        this.closed = true;
        this.#writer.close().catch(() => undefined);
        this.#pending?.done.reject(new Error("closed"));
        this.#arrived.resolve(undefined);
      },
    });
  }

  async *#received(): AsyncGenerator<Uint8Array> {
    for (;;) {
      await this.#arrived.promise;
      const pending = this.#pending;
      if (pending === undefined) return;
      this.#pending = undefined;
      this.#arrived = Promise.withResolvers<undefined>();
      if (this.closed) this.#arrived.resolve(undefined);
      pending.done.resolve(undefined);
      yield pending.bytes;
    }
  }

  raw(bytes: Uint8Array): void {
    void this.#writer.write(bytes).catch(() => undefined);
  }

  send(request: object): void {
    this.raw(encoder.encode(`${JSON.stringify({ v: 1, ...request })}\n`));
  }

  leave(): void {
    this.#writer.close().catch(() => undefined);
  }

  async next(): Promise<Message> {
    const result = await within(this.#lines.next(), "a message");
    if (result.done) throw new Error("disconnected");
    return parseObject(result.value.bytes) as unknown as Message;
  }

  /** The next messages in short form, up to and including this one. */
  async until(last: string): Promise<string[]> {
    const found: string[] = [];
    while (found.at(-1) !== last) found.push(brief(await this.next()));
    return found;
  }
}

/** Such as "replay 3 input", "5 line", "gap 1-4" or "tail Name: ". */
function brief(message: Message): string {
  switch (message.type) {
    case "event": {
      const { seq, kind } = message.event;
      return `${message.replay ? "replay " : ""}${seq} ${kind}`;
    }
    case "gap":
      return `gap ${message.from}-${message.to} ${message.reason}`;
    case "tail":
      return `tail ${message.tail.text}`;
    case "recording":
      return message.recording.state;
    case "error":
      return `error ${message.id ?? "-"} ${message.code}`;
    default:
      return message.type;
  }
}

class Harness {
  readonly files = new MemoryFiles();
  readonly store = new JsonlStore(this.files, "/h");
  readonly clock = new ManualClock();
  readonly upstream = scriptedDial();
  readonly session: LiveSession;
  readonly service: Service;
  #now = 0;

  constructor(memoryBytes?: number) {
    this.session = new LiveSession({
      info: { id, name: "fixture", started },
      store: this.store,
      dial: this.upstream.dial,
      clock: this.clock,
      now: () => this.#now++,
      log: () => undefined,
      ...(memoryBytes !== undefined && { memoryBytes }),
    });
    this.service = new Service({
      session: this.session,
      pid: 42,
      clock: this.clock,
      log: () => undefined,
    });
  }

  async connect(): Promise<this> {
    this.session.connect("fixture", 4000);
    await settle();
    return this;
  }

  async deliver(text: string): Promise<void> {
    this.upstream.deliver(encoder.encode(text));
    await settle();
  }

  async client(): Promise<TestClient> {
    const client = new TestClient(this.service);
    equal(brief(await client.next()), "hello");
    return client;
  }
}

const numbers = (from: number, to: number, shape: (seq: number) => string) =>
  Array.from({ length: to - from + 1 }, (_, index) => shape(from + index));

test("status and sessions are answered", async () => {
  const harness = await new Harness().connect();
  const client = new TestClient(harness.service);
  equal(await client.next(), {
    v: 1,
    type: "hello",
    session: id,
    name: "fixture",
    latest: 1,
  });
  client.send({ id: "a", op: "status" });
  equal(await client.next(), {
    v: 1,
    type: "status",
    id: "a",
    status: {
      session: id,
      name: "fixture",
      started,
      host: "fixture",
      port: 4000,
      connection: { name: "connected" },
      generation: 1,
      latest: 1,
      written: 1,
      recording: { state: "recording", lost: 0 },
      pid: 42,
      clients: 1,
    },
  });
  client.send({ id: "b", op: "sessions" });
  equal(await client.next(), {
    v: 1,
    type: "sessions",
    id: "b",
    sessions: [{ id, name: "fixture", started }],
  });
});

test("bad requests are refused and the next one still works", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  const refused: [object | string, string][] = [
    ["", "- bad-request"],
    ["{", "- bad-request"],
    ["[1]", "- bad-request"],
    [{ op: "status" }, "- bad-request"],
    [{ id: "x".repeat(129), op: "status" }, "- bad-request"],
    [{ id: "a", v: 2, op: "status" }, "a unsupported-version"],
    [{ id: "a", op: "dance" }, "a bad-request"],
    [{ id: "a", op: "subscribe", after: -1 }, "a bad-request"],
    [{ id: "a", op: "subscribe", after: "1" }, "a bad-request"],
    [{ id: "a", op: "subscribe", session: 1 }, "a bad-request"],
    [{ id: "a", op: "subscribe", kinds: [] }, "a bad-request"],
    [{ id: "a", op: "subscribe", kinds: ["lines"] }, "a bad-request"],
    [{ id: "a", op: "subscribe", after: 2 }, "a bad-position"],
    [{ id: "a", op: "subscribe", session: "../x" }, "a unknown-session"],
    [{ id: "a", op: "subscribe", session: earlier }, "a unknown-session"],
    [{ id: "a", op: "unsubscribe" }, "a not-subscribed"],
  ];
  for (const [request, wanted] of refused) {
    if (typeof request === "string") client.raw(encoder.encode(`${request}\n`));
    else client.send(request);
    equal(
      brief(await client.next()),
      `error ${wanted}`,
      JSON.stringify(request),
    );
  }
  client.raw(new Uint8Array([0x22, 0xe9, 0x22, 10]));
  equal(brief(await client.next()), "error - bad-request", "invalid UTF-8");
  client.send({ id: "a", op: "status" });
  equal(brief(await client.next()), "status");
});

test("requests may be divided or joined in any way", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  const request = (name: string) =>
    encoder.encode(`${JSON.stringify({ v: 1, id: name, op: "status" })}\n`);
  for (const byte of request("é😀")) client.raw(new Uint8Array([byte]));
  const first = await client.next();
  equal(first.type === "status" && first.id, "é😀");
  client.raw(new Uint8Array([...request("1"), ...request("2")]));
  for (const wanted of ["1", "2"]) {
    const message = await client.next();
    equal(message.type === "status" && message.id, wanted);
  }
});

test("an endless request ends the connection", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  client.raw(new Uint8Array(maximumRequestBytes + 1).fill(65));
  equal(brief(await client.next()), "error - bad-request");
  await settle();
  equal(client.closed, true);
});

test("a replay turns into live output without a seam", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("one\ntwo\nthr");
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 1 });
  equal(await client.until("recording"), [
    "subscribed",
    "replay 2 line",
    "replay 3 line",
    "live",
    "tail thr",
    "recording",
  ]);
  await harness.deliver("ee\nName: ");
  equal(await client.until("tail Name: "), ["4 line", "tail Name: "]);
  client.send({ id: "b", op: "subscribe" });
  equal(brief(await client.next()), "error b already-subscribed");

  const second = await harness.client();
  second.send({ id: "a", op: "subscribe" });
  equal(
    await second.until("recording"),
    ["subscribed", "live", "tail Name: ", "recording"],
    "without a position it begins now",
  );
});

test("an unfinished line skips to the latest for a slow client", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe" });
  await client.until("recording");
  for (const part of "abcdef") await harness.deliver(part);
  const [first, second] = [await client.next(), await client.next()];
  equal([brief(first), brief(second)], ["tail a", "tail abcdef"]);
  const revisions = [first, second].map((it) =>
    it.type === "tail" ? it.tail.revision : 0,
  );
  equal(revisions, [1, 6]);
});

test("a suspended client delays no one and later misses nothing", async () => {
  // Memory holds about 200 events, so the rest must come from storage.
  const harness = await new Harness(200 * 300).connect();
  const slow = await harness.client();
  const fast = await harness.client();
  for (const client of [slow, fast])
    client.send({ id: "a", op: "subscribe", after: 0 });
  equal(brief(await slow.next()), "subscribed");
  await fast.until("recording");

  let next = 2;
  for (let round = 0; round < 40; round++) {
    await harness.deliver("line\n".repeat(50));
    equal(
      await fast.until(`${next + 49} line`),
      numbers(next, next + 49, (seq) => `${seq} line`),
    );
    next += 50;
  }
  equal(next, 2_002);
  // Output also goes on arriving while the slow client catches up.
  const found: string[] = [];
  for (let round = 0; round < 10; round++) {
    for (let count = 0; count < 100; count++)
      found.push(brief(await slow.next()));
    await harness.deliver("line\n".repeat(10));
  }
  found.push(...(await slow.until("2101 line")));
  equal(
    found.filter((it) => it.endsWith("line") || it.startsWith("gap")),
    numbers(2, 2_101, (seq) => `${seq} line`),
  );
  equal(
    found.filter((it) => !it.endsWith(" line")),
    ["replay 1 connection", "live", "recording"],
  );
});

test("a burst larger than memory is saved whole", async () => {
  const harness = await new Harness().connect();
  // One read whose every byte is a line takes more than twice the memory.
  harness.upstream.deliver(new Uint8Array(40_000).fill(10));
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 0 });
  const found = await client.until("40001 line");
  equal(
    found.filter((it) => it.startsWith("gap")),
    [],
  );
  equal(found.filter((it) => it.endsWith(" line")).length, 40_000);
  equal(harness.session.recording.lost, 0);
});

test("events that nothing kept are an explicit gap", async () => {
  const harness = await new Harness(20 * 300).connect();
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe" });
  await client.until("recording");
  harness.files.room = 0;
  await harness.deliver("line\n".repeat(5));
  equal((await client.until("degraded")).at(-1), "degraded");
  await harness.deliver("line\n".repeat(100));
  const late = await harness.client();
  late.send({ id: "a", op: "subscribe", after: 0 });
  const found = await late.until("degraded");
  equal(found.slice(0, 2), ["subscribed", "replay 1 connection"]);
  equal(/^gap 2-\d+ not-recorded$/.test(found[2] ?? ""), true, found[2]);
});

test("only the kinds asked for are sent", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("one\ntwo\npart");
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 0, kinds: ["connection"] });
  equal(await client.until("recording"), [
    "subscribed",
    "replay 1 connection",
    "live",
    "recording",
  ]);
  await harness.deliver("\nthree\n");
  harness.upstream.finish();
  equal(brief(await client.next()), "6 connection");
});

test("a change elsewhere does not repeat the unfinished line", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe" });
  await client.until("recording");
  await harness.deliver("abc");
  equal(brief(await client.next()), "tail abc");
  // IAC WILL EOR
  harness.upstream.deliver(new Uint8Array([255, 251, 25]));
  await settle();
  await harness.deliver("d");
  equal(await client.until("tail abcd"), ["2 option", "tail abcd"]);
});

test("a long replay can be abandoned", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("line\n".repeat(5_000));
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 0 });
  equal(brief(await client.next()), "subscribed");
  client.send({ id: "b", op: "unsubscribe" });
  await settle();
  const { length } = await client.until("unsubscribed");
  equal(length < 1_000, true, `${length} messages`);
});

test("stopping sends even a long remainder", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("line\n".repeat(3_000));
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 0 });
  equal(brief(await client.next()), "subscribed");
  const closing = harness.session.close();
  harness.upstream.finish();
  await within(closing, "closing the session");
  const stopping = harness.service.stop();
  const found = await client.until("bye");
  equal(found.filter((it) => it.endsWith(" line")).length, 3_000);
  equal(found.includes("3002 connection"), true);
  await within(stopping, "stopping");
});

test("nothing more arrives after unsubscribing", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe" });
  await client.until("recording");
  client.send({ id: "b", op: "unsubscribe" });
  equal(brief(await client.next()), "unsubscribed");
  await harness.deliver("one\ntwo");
  client.send({ id: "c", op: "subscribe", after: 1 });
  equal(await client.until("tail two"), [
    "subscribed",
    "replay 2 line",
    "live",
    "tail two",
  ]);
});

test("an earlier session can be read to its end", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("one\n");
  const old = harness.store.create({ id: earlier, name: "old", started });
  for (let seq = 1; seq <= 3; seq++)
    await old.append([
      {
        type: "event",
        event: {
          v: 1,
          session: earlier,
          seq,
          time: started,
          generation: 1,
          kind: "line",
          text: "x",
          ending: "newline",
        },
      },
    ]);
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", session: earlier, after: 1 });
  equal(await client.until("end"), [
    "subscribed",
    "replay 2 line",
    "replay 3 line",
    "end",
  ]);
  client.send({
    id: "c",
    op: "subscribe",
    session: earlier,
    kinds: ["input"],
  });
  equal(await client.until("end"), ["subscribed", "end"]);
  client.send({ id: "b", op: "subscribe", session: id, after: 1 });
  equal((await client.until("live")).length, 3, "and then the current one");
});

test("storage that cannot be read ends only the subscription", async () => {
  const harness = await new Harness(5 * 300).connect();
  await harness.deliver("line\n".repeat(50));
  harness.files.before = (operation) => {
    if (operation === "read") throw new Error("not permitted");
  };
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 0 });
  equal(await client.until("error a storage-failed"), [
    "subscribed",
    "error a storage-failed",
  ]);
  client.send({ id: "b", op: "subscribe" });
  equal(brief(await client.next()), "subscribed");
});

test("clients that leave are forgotten, even while being written to", async () => {
  const harness = await new Harness().connect();
  const count = async (client: TestClient) => {
    client.send({ id: "a", op: "status" });
    const message = await client.next();
    return message.type === "status" && message.status.clients;
  };
  const stays = await harness.client();
  const leaves = await harness.client();
  leaves.send({ id: "a", op: "subscribe", after: 0 });
  await settle();
  equal(await count(stays), 2);
  leaves.leave();
  await settle();
  equal(await count(stays), 1);
  equal(leaves.closed, true);
});

test("there is a limit to how many can connect", async () => {
  const harness = await new Harness().connect();
  for (let count = 0; count < maximumClients; count++) await harness.client();
  const extra = new TestClient(harness.service);
  equal(brief(await extra.next()), "error - too-many-clients");
});

test("stopping sends what is left, and waits only so long", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("one\ntwo");
  const reading = await harness.client();
  const idle = await harness.client();
  const stuck = await harness.client();
  for (const client of [reading, stuck])
    client.send({ id: "a", op: "subscribe", after: 0 });
  await reading.until("recording");
  const closing = harness.session.close();
  harness.upstream.finish();
  equal(await within(closing, "closing the session"), true);
  const stopping = harness.service.stop();
  equal(await reading.until("bye"), ["3 line", "4 connection", "bye"]);
  equal(await idle.until("bye"), ["bye"]);
  harness.clock.advance(farewellMilliseconds);
  await within(stopping, "stopping");
  equal(
    [reading, idle, stuck].map(({ closed }) => closed),
    [true, true, true],
  );
});

test("a message is one line whatever it contains", () => {
  const text = encodeMessage({
    type: "error",
    code: "bad-request",
    message: "a\nb\u2028",
  });
  equal(text.indexOf("\n"), text.length - 1);
});

await runSuite();
