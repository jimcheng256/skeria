import { LiveSession } from "../../src/kernel/live-session.ts";
import {
  encodeMessage,
  maximumRequestBytes,
  parseObject,
  parseRequest,
  RequestError,
  type Message,
} from "../../src/service/messages.ts";
import {
  farewellMilliseconds,
  maximumClients,
  Service,
} from "../../src/service/server.ts";
import { splitLines } from "../../src/split-lines.ts";
import { JsonlStore } from "../../src/storage/jsonl.ts";
import type { WindowPolicy } from "../../src/session/window.ts";
import { greeting as greetingStep } from "./dialogue.ts";
import { ManualClock } from "./manual-clock.ts";
import { MemoryFiles } from "./memory-files.ts";
import { scriptedDial } from "./scripted-dial.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const id = "01985f00-0000-7000-8000-000000000002";
const earlier = "01985f00-0000-7000-8000-000000000001";
const started = "2026-01-01T00:00:00.000Z";
const encoder = new TextEncoder();

/** What Skeria announces at the start of every connection. */
const greeting = String.fromCharCode(...greetingStep.bytes);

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
  readonly store: JsonlStore;
  readonly clock = new ManualClock();
  readonly upstream = scriptedDial();
  readonly session: LiveSession;
  readonly service: Service;
  #now = 0;

  constructor(memoryBytes?: number, fileBytes?: number, window?: WindowPolicy) {
    this.store = new JsonlStore(this.files, "/h", fileBytes);
    this.session = new LiveSession({
      info: { id, name: "fixture", started },
      ...(window !== undefined && { window }),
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
    equal(this.upstream.sent.splice(0), [greeting], "the greeting");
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

async function recorded(harness: Harness) {
  const events = [];
  for await (const item of harness.session.replay(0, harness.session.latest))
    if (item.type === "event") events.push(item.event);
  return events;
}

async function identify(client: TestClient, name: string, number: number) {
  client.send({ id: "identity", op: "identify", name });
  equal(await client.next(), {
    v: 1,
    type: "identified",
    id: "identity",
    client: number,
  });
}

test("identify accepts 1 to 64 Unicode code points without controls", () => {
  const request = (name: unknown) =>
    parseRequest(
      encoder.encode(
        JSON.stringify({ v: 1, op: "identify", id: "name", name }),
      ),
    );
  for (const name of [" ", "🎮".repeat(64)])
    equal(request(name), { op: "identify", id: "name", name });
  for (const name of [
    undefined,
    42,
    "",
    "🎮".repeat(65),
    "x\u0000",
    "x\n",
    "x\u007f",
    "x\u0085",
    "\ud800",
  ]) {
    let result: unknown;
    try {
      result = request(name);
    } catch (error) {
      result = error instanceof RequestError && [error.id, error.code];
    }
    equal(result, ["name", "bad-request"]);
  }
});

test("message requests bound text and require positive addresses and references", () => {
  const base = {
    op: "message",
    id: "post",
    to: "broadcast",
    topic: "🎮".repeat(64),
    text: "🎮".repeat(4096),
  };
  const request = (fields: object) =>
    parseRequest(encoder.encode(JSON.stringify({ v: 1, ...base, ...fields })));
  equal(request({}), base);
  equal(request({ to: 2, replyTo: 1 }), { ...base, to: 2, replyTo: 1 });
  for (const fields of [
    { to: undefined },
    { to: 0 },
    { to: "2" },
    { to: 2.5 },
    { replyTo: 0 },
    { replyTo: Number.MAX_SAFE_INTEGER + 1 },
    { replyTo: null },
    { topic: "" },
    { topic: "🎮".repeat(65) },
    { topic: "hi\n" },
    { text: "" },
    { text: "🎮".repeat(4097) },
    { text: "line\rbreak" },
    { text: "\u001b[2J" },
    { text: "\u2028" },
    { text: "\ud800" },
  ]) {
    let result: unknown;
    try {
      result = request(fields);
    } catch (error) {
      result = error instanceof RequestError && [error.id, error.code];
    }
    equal(result, ["post", "bad-request"]);
  }
});

test("messages are attributed, routed and kept in the session history", async () => {
  const harness = await new Harness().connect();
  const sender = await harness.client();
  const recipient = await harness.client();
  const observer = await harness.client();
  const inspector = await harness.client();
  await identify(sender, "mapper", 1);
  for (const client of [sender, recipient, observer]) {
    client.send({ id: "sub", op: "subscribe", kinds: ["message"] });
    equal(await client.until("recording"), ["subscribed", "live", "recording"]);
  }

  sender.send({
    id: "post",
    op: "message",
    to: "broadcast",
    topic: "map",
    text: "Ready.",
  });
  const posted = await sender.next();
  if (posted.type !== "posted")
    throw new Error("expected the posting acknowledgement");
  const broadcast = await recipient.next();
  if (broadcast.type !== "event" || broadcast.event.kind !== "message")
    throw new Error("expected the broadcast message");
  const { seq, client, to, topic, text } = broadcast.event;
  equal(
    [seq, client, to, topic, text],
    [posted.seq, { number: 1, name: "mapper" }, "broadcast", "map", "Ready."],
  );
  equal(await observer.next(), broadcast);

  recipient.send({
    id: "reply",
    op: "message",
    to: 1,
    topic: "map",
    text: "Thanks.",
    replyTo: seq,
  });
  const replied = await recipient.next();
  if (replied.type !== "posted")
    throw new Error("expected the reply acknowledgement");
  const reply = await sender.next();
  if (reply.type !== "event" || reply.event.kind !== "message")
    throw new Error("expected the direct reply");
  equal(
    [reply.event.seq, reply.event.client, reply.event.to, reply.event.replyTo],
    [replied.seq, { number: 2 }, 1, seq],
  );

  sender.send({
    id: "missing",
    op: "message",
    to: 4,
    topic: "map",
    text: "Hi.",
  });
  equal(brief(await sender.next()), "error missing unknown-client");
  sender.send({
    id: "future",
    op: "message",
    to: 2,
    topic: "map",
    text: "Hi.",
    replyTo: replied.seq + 1,
  });
  equal(brief(await sender.next()), "error future bad-position");

  observer.send({ id: "unsub", op: "unsubscribe" });
  equal(brief(await observer.next()), "unsubscribed");
  observer.send({ id: "catch-up", op: "subscribe", last: 1 });
  equal(await observer.until("recording"), [
    "subscribed",
    `replay ${seq} message`,
    "live",
    "recording",
  ]);

  sender.send({ id: "unsub", op: "unsubscribe" });
  equal(brief(await sender.next()), "unsubscribed");
  sender.send({
    id: "catch-up",
    op: "subscribe",
    after: seq - 1,
    kinds: ["message"],
  });
  equal(await sender.until("recording"), [
    "subscribed",
    `replay ${replied.seq} message`,
    "live",
    "recording",
  ]);

  inspector.send({
    id: "page",
    op: "history",
    before: replied.seq + 1,
    kinds: ["message"],
  });
  const history = await inspector.next();
  if (history.type !== "history") throw new Error("expected message history");
  equal(
    history.items.map((item) =>
      item.type === "event" ? item.event.seq : item.type,
    ),
    [seq, replied.seq],
  );
  equal(harness.upstream.sent, []);
  for (const client of [sender, recipient, observer, inspector]) client.leave();
});

test("annotations preserve the target and journal attribution", async () => {
  const harness = await new Harness().connect();
  const author = await harness.client();
  const watcher = await harness.client();
  await identify(author, "mapper", 1);
  await harness.deliver("Market Square\r\n");
  const target = harness.session.latest;
  watcher.send({ id: "sub", op: "subscribe", kinds: ["annotation"], after: 0 });
  await watcher.until("recording");
  const post = {
    id: "tag",
    op: "annotate",
    target,
    topic: "map.room",
    data: { name: "Market Square" },
  };
  for (const invalid of [
    { target: 0 },
    { data: undefined },
    { data: "x".repeat(8192) },
  ]) {
    author.send({ ...post, ...invalid });
    equal(brief(await author.next()), "error tag bad-request");
  }
  author.send({ ...post, target: target + 1 });
  equal(brief(await author.next()), "error tag unknown-target");
  author.send(post);
  equal(await author.next(), {
    v: 1,
    type: "annotated",
    id: "tag",
    seq: target + 1,
  });
  const received = await watcher.next();
  if (received.type !== "event" || received.event.kind !== "annotation")
    throw new Error("missing annotation");
  const { client, topic, data } = received.event;
  equal(
    [received.event.target, client, topic, data],
    [target, { number: 1, name: "mapper" }, post.topic, post.data],
  );
  watcher.send({ ...post, data: null });
  equal(brief(await watcher.next()), "annotated");
  const events = await recorded(harness);
  equal(
    events.slice(-3).map(({ kind }) => kind),
    ["line", "annotation", "annotation"],
  );
  equal(harness.upstream.sent, []);
  author.leave();
  watcher.leave();
});

test("drafts and addressed suggestions follow editor presence and ECHO", async () => {
  const harness = await new Harness().connect();
  const editor = await harness.client();
  const viewer = await harness.client();
  const silent = await harness.client();
  await identify(editor, "editor", 1);
  await identify(viewer, "observer", 2);
  viewer.send({
    id: "watch",
    op: "subscribe",
    inputDrafts: "watch",
    kinds: ["annotation"],
  });
  await viewer.until("recording");
  const post = { id: "draft", op: "input-draft", revision: 1, text: "look" };
  viewer.send(post);
  equal(brief(await viewer.next()), "error draft not-an-editor");
  editor.send({
    id: "edit",
    op: "subscribe",
    inputDrafts: "edit",
    kinds: ["annotation"],
  });
  await editor.until("recording");
  viewer.send({ id: "status", op: "status" });
  const status = await viewer.next();
  if (status.type !== "status") throw new Error("missing status");
  equal(
    status.status.connected.map(({ number, inputDrafts }) => [
      number,
      inputDrafts,
    ]),
    [
      [1, "edit"],
      [2, "watch"],
    ],
  );
  for (const invalid of [
    { revision: 0 },
    { text: "a\nb" },
    { text: "é".repeat(2048) },
  ]) {
    editor.send({ ...post, ...invalid });
    equal(brief(await editor.next()), "error draft bad-request");
  }
  editor.send(post);
  equal(brief(await editor.next()), "draft-shared");
  const snapshot = {
    v: 1,
    type: "input-draft",
    client: { number: 1, name: "editor" },
    revision: 1,
    text: "look",
  };
  equal(await viewer.next(), snapshot);
  editor.send(post);
  equal(brief(await editor.next()), "error draft stale-draft");

  const late = await harness.client();
  late.send({ id: "watch", op: "subscribe", inputDrafts: "watch" });
  equal(await late.until("input-draft"), [
    "subscribed",
    "live",
    "recording",
    "input-draft",
  ]);
  const suggestion = {
    id: "offer",
    op: "suggest-input",
    to: 1,
    baseRevision: 1,
    text: "look north",
  };
  viewer.send({ ...suggestion, to: 2 });
  equal(brief(await viewer.next()), "error offer not-an-editor");
  viewer.send(suggestion);
  equal(await viewer.next(), {
    v: 1,
    type: "suggestion-forwarded",
    id: "offer",
    suggestion: "s1",
  });
  equal(await editor.next(), {
    v: 1,
    type: "input-suggestion",
    suggestion: "s1",
    client: { number: 2, name: "observer" },
    text: "look north",
    baseRevision: 1,
  });
  editor.send({
    ...post,
    revision: 2,
    text: "look north",
    appliedSuggestion: "s1",
  });
  equal(brief(await editor.next()), "draft-shared");
  const applied = {
    ...snapshot,
    revision: 2,
    text: "look north",
    appliedSuggestion: "s1",
  };
  equal(await viewer.next(), applied);
  equal(await late.next(), applied);
  equal(
    (await recorded(harness)).map(({ kind }) => kind),
    ["connection", "client", "client"],
  );
  equal(harness.upstream.sent, []);
  silent.send({ id: "status", op: "status" });
  equal(brief(await silent.next()), "status");

  harness.upstream.deliver(new Uint8Array([255, 251, 1]));
  equal(await viewer.next(), { ...snapshot, revision: 2, text: null });
  editor.send({ ...post, revision: 3 });
  equal(brief(await editor.next()), "error draft input-hidden");
  viewer.send(suggestion);
  equal(brief(await viewer.next()), "error offer input-hidden");
  harness.upstream.deliver(new Uint8Array([255, 252, 1]));
  await settle();
  editor.send({ ...post, revision: 3, text: "" });
  equal(brief(await editor.next()), "draft-shared");
  equal(await viewer.next(), { ...snapshot, revision: 3, text: "" });
  editor.send({ id: "off", op: "unsubscribe" });
  equal(brief(await editor.next()), "unsubscribed");
  equal(await viewer.next(), { ...snapshot, revision: 3, text: null });
  viewer.send({ id: "status", op: "status" });
  const after = await viewer.next();
  if (after.type !== "status") throw new Error("missing status");
  equal(
    after.status.connected.find(({ number }) => number === 1)?.inputDrafts,
    undefined,
  );
  for (const client of [editor, viewer, silent, late]) client.leave();
});

test("connection numbers and names track each client and its history", async () => {
  const harness = await new Harness().connect();
  const { client: first, grant } = await controller(harness);
  const second = await harness.client();
  await identify(first, "play", 1);
  await identify(second, "play", 2);
  await identify(first, "play", 1);
  equal(harness.session.latest, 4, "same name records nothing");
  first.send({ id: "one", op: "send", grant, text: "one" });
  await first.until("settled");
  await identify(first, "renamed", 1);
  first.send({ id: "two", op: "send", grant, text: "two" });
  await first.until("settled");
  await harness.deliver("output\n");
  // A connection that only asks has no number, and is not listed.
  const newest = new TestClient(harness.service);
  const hello = await newest.next();
  equal(hello.type === "hello" && "client" in hello, false);
  newest.send({ id: "s", op: "status" });
  const status = await newest.next();
  equal(status.type === "status" && status.status.connected, [
    { number: 1, name: "renamed", controlling: true },
    { number: 2, name: "play", controlling: false },
  ]);
  second.send({ id: "take", op: "acquire", takeover: true });
  equal(brief(await second.next()), "acquired");
  equal(await first.next(), {
    v: 1,
    type: "revoked",
    grant,
    reason: "takeover",
    by: { number: 2, name: "play" },
    seq: (await controlEvents(harness)).at(-1),
  });
  second.leave();
  newest.leave();
  await settle();
  const last = await harness.client();
  last.send({ id: "s", op: "status" });
  const after = await last.next();
  equal(after.type === "status" && after.status.connected, [
    { number: 1, name: "renamed", controlling: false },
  ]);
  equal(
    (await recorded(harness)).map((event) => [event.kind, event.client]),
    [
      ["connection", undefined],
      ["control", { number: 1 }],
      ["client", { number: 1, name: "play" }],
      ["client", { number: 2, name: "play" }],
      ["input", { number: 1, name: "play" }],
      ["client", { number: 1, name: "renamed" }],
      ["input", { number: 1, name: "renamed" }],
      ["line", undefined],
      ["control", { number: 2, name: "play" }],
      ["control", { number: 2, name: "play" }],
      ["client", { number: 2, name: "play" }],
    ],
  );
  last.send({ id: "page", op: "history", before: 12, kinds: ["client"] });
  equal(
    (await historyPage(last)).items.map(
      (item) =>
        item.type === "event" &&
        item.event.kind === "client" && [
          item.event.state,
          item.event.client.number,
        ],
    ),
    [
      ["identified", 1],
      ["identified", 2],
      ["identified", 1],
      ["left", 2],
    ],
  );
});

test("a requested close keeps its origin and named departures are saved before bye", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  const other = await harness.client();
  const anonymous = await harness.client();
  await identify(client, "disconnect", 1);
  await identify(other, "watcher", 2);
  anonymous.send({
    id: "watch",
    op: "subscribe",
    kinds: ["client", "connection"],
  });
  await anonymous.until("recording");
  client.send({ id: "d", op: "disconnect", generation: 1 });
  equal(brief(await client.next()), "disconnecting");
  const closing = harness.session.close(() => {
    harness.service.endClients();
  });
  harness.upstream.finish();
  equal(await within(closing, "closing the session"), true);
  const stopping = harness.service.stop();
  equal(await anonymous.until("bye"), [
    "4 connection",
    "5 client",
    "6 client",
    "bye",
  ]);
  harness.clock.advance(farewellMilliseconds);
  await within(stopping, "stopping");
  const events = [];
  for await (const item of harness.store.read(id, 3)) {
    if (item.type === "event") events.push(item.event);
  }
  equal(
    events.map((event) => [event.kind, event.client]),
    [
      ["connection", { number: 1, name: "disconnect" }],
      ["client", { number: 1, name: "disconnect" }],
      ["client", { number: 2, name: "watcher" }],
    ],
  );
  equal(
    events[0]?.kind === "connection" &&
      events[0].state === "closed" &&
      events[0].cause.kind,
    "requested",
  );
  equal(
    events.slice(1).map((event) => event.kind === "client" && event.state),
    ["left", "left"],
  );
});

test("status and sessions are answered", async () => {
  const harness = await new Harness().connect();
  const client = new TestClient(harness.service);
  equal(await client.next(), {
    v: 1,
    type: "hello",
    capabilities: {
      maximumRequestBytes: 135168,
      directedEphemeral: {
        maximumDataBytes: 131072,
        maximumPendingBytes: 4194304,
        maximumTotalPendingBytes: 16777216,
      },
      ephemeralBroadcast: true,
      expectedGrant: true,
      controlLease: true,
    },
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
      controlled: false,
      serverEchoes: false,
      window: {
        columns: 100,
        rows: 24,
        follow: false,
        presetColumns: 100,
        presetRows: 24,
      },
      latest: 1,
      written: 1,
      recording: { state: "recording", lost: 0 },
      pid: 42,
      clients: 0,
      connected: [],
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
    [{ id: "a", op: "subscribe", last: -1 }, "a bad-request"],
    [{ id: "a", op: "subscribe", last: 1, after: 0 }, "a bad-request"],
    [{ id: "a", op: "unsubscribe" }, "a not-subscribed"],
    [{ id: "a", op: "gmcp", grant: 1 }, "a bad-request"],
    [
      { id: "a", op: "gmcp", grant: 1, package: "A", data: {} },
      "a bad-request",
    ],
    [{ id: "a", op: "gmcp", grant: 1, package: "A" }, "a not-in-control"],
    [{ id: "a", op: "resize", columns: 80 }, "a bad-request"],
    [{ id: "a", op: "resize", rows: 24 }, "a bad-request"],
    [{ id: "a", op: "resize", columns: 0, rows: 24 }, "a bad-request"],
    [{ id: "a", op: "resize", columns: 80, rows: 65_536 }, "a bad-request"],
    [{ id: "a", op: "resize", columns: "80", rows: 24 }, "a bad-request"],
    [{ id: "a", op: "resize", columns: 80.5, rows: 24 }, "a bad-request"],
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

test("a status request may fill the frame before LF", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  const json = JSON.stringify({ v: 1, id: "full", op: "status" });
  client.raw(encoder.encode(json.padEnd(maximumRequestBytes)));
  client.raw(encoder.encode("\n"));
  equal(brief(await client.next()), "status");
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
  late.send({
    id: "tag",
    op: "annotate",
    target: 2,
    topic: "test",
    data: null,
  });
  equal(brief(await late.next()), "error tag unknown-target");
});

async function historyPage(client: TestClient) {
  const page = await client.next();
  if (page.type !== "history")
    throw new Error(`expected history, got ${brief(page)}`);
  return page;
}

test("topic filters select subtrees across delivery and history without changing routing", async () => {
  const harness = await new Harness().connect();
  const author = await harness.client();
  const watcher = await harness.client();
  const partner = await harness.client();
  await identify(watcher, "watcher", 1);
  await identify(partner, "partner", 2);
  const publish = async (fields: object) => {
    author.send({ id: "post", ...fields });
    const result = await author.next();
    if (result.type !== "posted" && result.type !== "annotated")
      throw new Error(`expected a publication, got ${brief(result)}`);
    return result.seq;
  };
  const note = (topic: string) =>
    publish({ op: "annotate", topic, target: 1, data: null });
  const post = (topic: string, to: number | "broadcast" = "broadcast") =>
    publish({ op: "message", to, topic, text: "message" });
  const filter = {
    kinds: ["line", "message", "annotation"],
    topics: ["map", "combat.damage"],
  };
  const exact = await note("map");
  await note("mapper");
  const child = await post("map.room.isDark");
  const privateMessage = await post("map.room", 2);
  await post("Map.exit");
  const other = await note("combat.damage.fire");
  const excluded = await note("combat.damages");
  watcher.send({ id: "last", op: "subscribe", last: 3, ...filter });
  equal(await watcher.until("recording"), [
    "subscribed",
    `replay ${exact} annotation`,
    `replay ${child} message`,
    `replay ${other} annotation`,
    "live",
    "recording",
  ]);

  await post("mapping");
  const direct = await post("map.exit", 1);
  equal(brief(await watcher.next()), `${direct} message`);
  await harness.deliver("plain line\n");
  const line = harness.session.latest;
  equal(brief(await watcher.next()), `${line} line`);

  watcher.send({ id: "page", op: "history", before: line + 1, ...filter });
  equal(
    (await historyPage(watcher)).items.map((item) =>
      item.type === "event" ? item.event.seq : item.type,
    ),
    [exact, child, privateMessage, other, direct, line],
  );
  watcher.send({ id: "one", op: "get-event", seq: excluded });
  const result = await watcher.next();
  if (result.type !== "event-result" || result.item.type !== "event")
    throw new Error("expected exact lookup");
  equal(result.item.event.seq, excluded);

  const old = harness.store.create({ id: earlier, name: "old", started });
  for (const [index, topic] of ["maple", "map.room"].entries())
    await old.append([
      {
        type: "event",
        event: {
          v: 1,
          session: earlier,
          seq: index + 1,
          time: started,
          generation: 1,
          kind: "annotation",
          target: 1,
          client: { number: 3 },
          topic,
          data: null,
        },
      },
    ]);
  partner.send({
    id: "saved",
    op: "subscribe",
    session: earlier,
    topics: ["map"],
  });
  equal(await partner.until("end"), [
    "subscribed",
    "replay 2 annotation",
    "end",
  ]);
  for (const client of [author, watcher, partner]) client.leave();
});

test("topic hints replace live roster metadata without writing journal events", async () => {
  const harness = await new Harness().connect();
  const publisher = await harness.client();
  const inspector = await harness.client();
  const request = (topics: unknown) => {
    publisher.send({ id: "hints", op: "advertise-topics", topics });
  };
  const roster = async () => {
    inspector.send({ id: "roster", op: "status" });
    const result = await inspector.next();
    if (result.type !== "status") throw new Error("expected status");
    equal(result.status.latest, 1);
    return result.status.connected;
  };
  for (const topics of [
    [],
    { input: ["map"] },
    { message: ["bad\n"] },
    {
      message: Array(20).fill("map") as string[],
      annotation: Array(20).fill("map") as string[],
    },
  ]) {
    request(topics);
    equal(brief(await publisher.next()), "error hints bad-request");
  }
  for (const topics of [
    [],
    [""],
    ["map", 1],
    Array(33).fill("map") as string[],
  ]) {
    publisher.send({ id: "filter", op: "subscribe", topics });
    equal(brief(await publisher.next()), "error filter bad-request");
  }
  request({});
  equal(await publisher.next(), {
    v: 1,
    type: "topics-advertised",
    id: "hints",
  });
  equal(await roster(), []);
  request({ message: ["map"], annotation: ["look"] });
  equal(await publisher.next(), {
    v: 1,
    type: "topics-advertised",
    id: "hints",
    client: 1,
  });
  equal(await roster(), [
    {
      number: 1,
      controlling: false,
      topics: { message: ["map"], annotation: ["look"] },
    },
  ]);
  request({ annotation: ["map.room"] });
  equal(brief(await publisher.next()), "topics-advertised");
  equal((await roster())[0]?.topics, { annotation: ["map.room"] });
  request({});
  equal(brief(await publisher.next()), "topics-advertised");
  equal(await roster(), [{ number: 1, controlling: false }]);
  request({ message: ["map"] });
  equal(brief(await publisher.next()), "topics-advertised");
  publisher.leave();
  await settle();
  equal(await roster(), []);
  inspector.leave();
});

test("get-event returns exactly one recorded entry without joining the session", async () => {
  const harness = await new Harness(6_000).connect();
  for (let batch = 0; batch < 6; batch++)
    await harness.deliver("line\n".repeat(20));
  const latest = harness.session.latest;
  const read = await harness.client();
  let diskReads = 0;
  harness.files.before = (operation) => {
    if (operation === "read") diskReads++;
  };

  for (const [seq, kind] of [
    [latest, "line"],
    [1, "connection"],
    [latest, "line"],
  ] as const) {
    read.send({ id: "lookup", op: "get-event", seq });
    const result = await read.next();
    if (result.type !== "event-result" || result.item.type !== "event")
      throw new Error("expected a recorded entry");
    equal(
      [result.id, result.item.event.seq, result.item.event.kind],
      ["lookup", seq, kind],
    );
    if (seq === 1) equal(diskReads > 0, true, "the older entry is on disk");
  }
  for (const seq of [undefined, 0, -1, 1.2, "1", Number.MAX_SAFE_INTEGER + 1]) {
    read.send({ id: "bad", op: "get-event", seq });
    equal(brief(await read.next()), "error bad bad-request");
  }
  read.send({ id: "future", op: "get-event", seq: latest + 1 });
  equal(brief(await read.next()), "error future bad-position");
  read.send({ id: "status", op: "status" });
  const status = await read.next();
  if (status.type !== "status") throw new Error("expected status");
  equal(
    [status.status.latest, status.status.clients, status.status.connected],
    [latest, 0, []],
  );

  await identify(read, "reader", 1);
  read.leave();
});

test("a pending exact lookup shares the history limit and leaves live events flowing", async () => {
  const harness = await new Harness(6_000).connect();
  for (let batch = 0; batch < 6; batch++)
    await harness.deliver("old\n".repeat(20));
  const client = await harness.client();
  client.send({ id: "sub", op: "subscribe", kinds: ["line"] });
  await client.until("recording");

  const reading = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  harness.files.before = async (operation) => {
    if (operation !== "read") return;
    reading.resolve(undefined);
    await release.promise;
  };
  const next = harness.session.latest + 1;
  client.send({ id: "lookup", op: "get-event", seq: 1 });
  try {
    await within(reading.promise, "the lookup disk read");
    client.send({ id: "page", op: "history", before: next });
    equal(brief(await client.next()), "error page history-busy");
    await harness.deliver("live\n");
    equal(brief(await client.next()), `${next} line`);
  } finally {
    release.resolve(undefined);
  }
  equal(brief(await client.next()), "event-result");
  harness.files.before = (operation) => {
    if (operation === "read") throw new Error("unreadable journal");
  };
  client.send({ id: "failed", op: "get-event", seq: 1 });
  equal(brief(await client.next()), "error failed storage-failed");
  client.leave();
});

test("history request parsing checks field types and accepts the maximum limit", () => {
  const request = (fields: object) =>
    parseRequest(
      encoder.encode(
        JSON.stringify({ v: 1, op: "history", id: "page", ...fields }),
      ),
    );
  for (const fields of [{}, { before: "42" }, { before: 42, limit: 1.5 }]) {
    let result: unknown;
    try {
      result = request(fields);
    } catch (error) {
      result = error instanceof RequestError && [error.id, error.code];
    }
    equal(result, ["page", "bad-request"]);
  }
  equal(request({ before: 42, limit: 500 }), {
    op: "history",
    id: "page",
    before: 42,
    limit: 500,
  });
});

test("history pages are exclusive, filtered, and can reach the start", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("a\nb\nc\n");
  const client = await harness.client();
  client.send({
    id: "one",
    op: "history",
    before: 5,
    limit: 2,
    kinds: ["line"],
  });
  const first = await historyPage(client);
  equal(
    [first.id, first.session, first.before, first.nextBefore],
    ["one", id, 5, 3],
  );
  equal(
    first.items.map((it) => it.type === "event" && it.event.seq),
    [3, 4],
  );
  client.send({
    id: "two",
    op: "history",
    before: first.nextBefore,
    kinds: ["line"],
  });
  const second = await historyPage(client);
  equal(second.nextBefore, 1);
  equal(
    second.items.map((it) => it.type === "event" && it.event.seq),
    [2],
  );
  client.send({ id: "start", op: "history", before: 1 });
  const empty = await historyPage(client);
  equal([empty.nextBefore, empty.items], [1, []]);
  for (const [fields, code] of [
    [{ before: 6 }, "bad-position"],
    [{ before: -1 }, "bad-position"],
    [{ before: 1.5 }, "bad-request"],
    [{ before: 5, kinds: [] }, "bad-request"],
    [{ before: 5, kinds: ["missing"] }, "bad-request"],
    [{ before: 5, limit: 0 }, "bad-request"],
    [{ before: 5, limit: 501 }, "bad-request"],
  ] as const) {
    client.send({ id: "invalid", op: "history", ...fields });
    equal(brief(await client.next()), `error invalid ${code}`);
  }
});

test("empty filtered pages advance by at most 2,000 positions", async () => {
  const harness = await new Harness().connect();
  await harness.deliver("\n".repeat(2_010));
  const client = await harness.client();
  client.send({
    id: "empty",
    op: "history",
    before: 2_012,
    kinds: ["connection"],
  });
  const page = await historyPage(client);
  equal([page.nextBefore, page.items], [12, []]);
});

test("history pages clip lost ranges to the requested bounds", async () => {
  const harness = await new Harness(20 * 300).connect();
  harness.files.room = 0;
  await harness.deliver("line\n".repeat(2_100));
  const client = await harness.client();
  client.send({
    id: "gap",
    op: "history",
    before: 2_050,
    kinds: ["connection"],
    topics: ["map"],
  });
  const page = await historyPage(client);
  equal(
    [page.nextBefore, page.items],
    [50, [{ type: "gap", from: 50, to: 2_049, reason: "not-recorded" }]],
  );
  client.send({ id: "one-gap", op: "get-event", seq: 100 });
  equal(await client.next(), {
    v: 1,
    type: "event-result",
    id: "one-gap",
    item: { type: "gap", from: 100, to: 100, reason: "not-recorded" },
  });
});

test("history keeps the newest items under its byte target or sends one large item", async () => {
  const harness = await new Harness().connect();
  const line = "é".repeat(50_000);
  for (let index = 0; index < 4; index++) await harness.deliver(`${line}\n`);
  const client = await harness.client();
  client.send({ id: "bytes", op: "history", before: 6 });
  const page = await historyPage(client);
  equal(
    page.items.map((it) => it.type === "event" && it.event.seq),
    [4, 5],
  );
  equal(page.nextBefore, 4);
  equal(encoder.encode(encodeMessage(page)).length <= 256 * 1024, true);
  // Escaped control characters can make JSON much larger than the decoded line.
  await harness.deliver(`${"\x01".repeat(50_000)}\n`);
  client.send({ id: "large", op: "history", before: 7 });
  const large = await historyPage(client);
  equal(
    large.items.map((it) => it.type === "event" && it.event.seq),
    [6],
  );
  equal(large.nextBefore, 6);
  equal(encoder.encode(encodeMessage(large)).length > 256 * 1024, true);
});

test("a pending disk page leaves live events and commands flowing", async () => {
  const harness = await new Harness(6_000).connect();
  for (let batch = 0; batch < 10; batch++)
    await harness.deliver("old\n".repeat(10));
  const { client, grant } = await controller(harness);
  client.send({ id: "live", op: "subscribe" });
  await client.until("recording");

  const reading = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  harness.files.before = async (operation) => {
    if (operation !== "read") return;
    reading.resolve(undefined);
    await release.promise;
  };
  client.send({ id: "page", op: "history", before: 102 });
  try {
    await within(reading.promise, "the history disk read");
    client.send({ id: "duplicate", op: "history", before: 102 });
    equal(brief(await client.next()), "error duplicate history-busy");
    client.send({ id: "move", op: "send", grant, text: "north" });
    const answers = await client.until("settled");
    equal(answers.includes("accepted"), true);
    await harness.deliver("new\n");
    equal((await client.until("104 line")).at(-1), "104 line");
  } finally {
    release.resolve(undefined);
  }
  const page = await historyPage(client);
  equal([page.nextBefore, page.items.length], [1, 101]);
  equal(page.items.at(-1)?.type, "event");
});

test("history joins multiple disk segments and memory in order", async () => {
  const harness = await new Harness(6_000, 256).connect();
  for (let batch = 0; batch < 6; batch++)
    await harness.deliver("line\n".repeat(20));
  const client = await harness.client();
  harness.files.before = (operation) => {
    if (operation === "read") throw new Error("history file unavailable");
  };
  client.send({ id: "page", op: "history", before: 122, limit: 100 });
  equal(brief(await client.next()), "error page storage-failed");

  const segments = new Set<string>();
  harness.files.before = (operation, path) => {
    if (operation === "read") segments.add(path);
  };
  client.send({ id: "retry", op: "history", before: 122, limit: 100 });
  const page = await historyPage(client);
  equal(page.nextBefore, 22);
  equal(
    page.items.map((it) => it.type === "event" && it.event.seq),
    Array.from({ length: 100 }, (_, index) => index + 22),
  );
  equal(segments.size > 1, true);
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

const gmcpOn = "\u00ff\u00fb\u00c9";
const gmcpFrom = (text: string) => `\u00ff\u00fa\u00c9${text}\u00ff\u00f0`;
const raw = (text: string) =>
  Uint8Array.from(text, (character) => character.charCodeAt(0));

test("the last events are counted among the kinds asked for", async () => {
  // Little memory, so that some of them are only in storage.
  const harness = await new Harness(200_000).connect();
  harness.upstream.deliver(raw(gmcpOn));
  for (const name of ["one", "two", "three"]) {
    harness.upstream.deliver(raw(`${name}\r\n`));
    harness.upstream.deliver(raw(gmcpFrom("Char.Vitals {}").repeat(700)));
    await settle();
  }
  const read = async (fields: object) => {
    const client = await harness.client();
    client.send({ id: "a", op: "subscribe", ...fields });
    const found = await client.until("live");
    client.leave();
    return found.slice(1, -1);
  };
  const kinds = ["line", "connection"];
  // 1 connection, 2 option, 3 and 4 the introduction, then each line and its messages.
  const all = [
    "replay 1 connection",
    "replay 5 line",
    "replay 706 line",
    "replay 1407 line",
  ];
  for (const last of [0, 1, 2, 3, 4, 5, 1_000_000])
    equal(
      await read({ kinds, last }),
      last === 0 ? [] : all.slice(-last),
      `${last}`,
    );
  equal(await read({ kinds: ["input"], last: 3 }), []);
  equal(await read({ last: 2 }), ["replay 2106 gmcp", "replay 2107 gmcp"]);
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", session: earlier, last: 1 });
  equal(brief(await client.next()), "error a unknown-session");
});

test("GMCP needs control, and goes out in order with commands", async () => {
  const harness = await new Harness().connect();
  const { sent } = harness.upstream;
  const client = await harness.client();
  client.send({ id: "a", op: "acquire" });
  equal(brief(await client.next()), "acquired");
  client.send({ id: "b", op: "gmcp", grant: 1, package: "Core.Ping" });
  equal(brief(await client.next()), "error b gmcp-off");
  harness.upstream.deliver(raw(gmcpOn));
  await settle();
  sent.length = 0;

  client.send({ id: "c", op: "send", grant: 1, text: "north" });
  client.send({ id: "d", op: "gmcp", grant: 1, package: "Core.Ping" });
  client.send({
    id: "e",
    op: "gmcp",
    grant: 1,
    package: "Room.Get",
    data: "[1]",
  });
  for (let settled = 0; settled < 3;)
    if (brief(await client.next()) === "settled") settled++;
  equal(sent, ["north\r\n", gmcpFrom("Core.Ping"), gmcpFrom("Room.Get [1]")]);
  client.send({ id: "f", op: "gmcp", grant: 1, package: "Two Words" });
  equal(brief(await client.next()), "error f bad-request");

  // What is still queued when another client takes over is not sent.
  harness.upstream.pause();
  client.send({ id: "g", op: "gmcp", grant: 1, package: "First" });
  client.send({ id: "h", op: "gmcp", grant: 1, package: "Second" });
  await client.until("accepted");
  await client.until("accepted");
  const other = await harness.client();
  other.send({ id: "a", op: "acquire", takeover: true });
  equal(brief(await other.next()), "acquired");
  harness.upstream.resume();
  const outcomes = [];
  while (outcomes.length < 2) {
    const message = await client.next();
    if (message.type === "settled") outcomes.push(message.outcome);
  }
  equal(outcomes, ["written", "discarded"]);
  equal(sent.slice(3), [gmcpFrom("First")]);

  other.send({
    id: "b",
    op: "subscribe",
    after: 0,
    kinds: ["gmcp", "input-failed"],
  });
  const events = [];
  for (;;) {
    const message = await other.next();
    if (message.type === "live") break;
    if (message.type !== "event") continue;
    const { event } = message;
    if (event.kind === "gmcp")
      events.push([event.package, event.grant, event.request, event.client]);
    else events.push([event.kind, event.client]);
  }
  equal(events, [
    ["Core.Hello", undefined, undefined, undefined],
    ["Core.Supports.Set", undefined, undefined, undefined],
    ["Core.Ping", 1, "d", { number: 1 }],
    ["Room.Get", 1, "e", { number: 1 }],
    ["First", 1, "g", { number: 1 }],
    ["Second", 1, "h", { number: 1 }],
    ["input-failed", undefined],
  ]);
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
  client.send({ ...watchViews, session: earlier });
  equal(brief(await client.next()), "error watch bad-request");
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

const naws = (columns: number, rows: number) =>
  String.fromCharCode(255, 250, 31, 0, columns, 0, rows, 255, 240);

/** The game asks for the size of the window. */
async function askSize(harness: Harness) {
  harness.upstream.deliver(Uint8Array.from([255, 253, 31]));
  await settle();
}

async function windowOf(client: TestClient) {
  client.send({ id: "s", op: "status" });
  const message = await client.next();
  if (message.type !== "status") throw new Error(message.type);
  const { columns, rows, follow } = message.status.window;
  return `${columns}x${rows}${follow ? " follow" : ""}`;
}

test("under follow, the client in control lends its size", async () => {
  const policy = { follow: true, columns: 90, rows: 20 };
  const harness = await new Harness(undefined, undefined, policy).connect();
  await askSize(harness);
  equal(harness.upstream.sent.splice(0), [naws(90, 20)]);
  const [holder, watcher] = [await harness.client(), await harness.client()];
  holder.send({ id: "a", op: "acquire", takeover: false });
  equal(brief(await holder.next()), "acquired");
  for (const [client, applied] of [
    [holder, true],
    [watcher, false],
  ] as const) {
    client.send({ id: "r", op: "resize", columns: 80, rows: 30 });
    equal(await client.next(), { v: 1, type: "resized", id: "r", applied });
  }
  await settle();
  equal(harness.upstream.sent, []);
  harness.clock.advance(300);
  await settle();
  equal(harness.upstream.sent.splice(0), [naws(80, 30)]);
  equal(await windowOf(watcher), "80x30 follow");
  // Leaving takes the size away, and the preset applies again.
  holder.leave();
  await settle();
  harness.clock.advance(300);
  await settle();
  equal(harness.upstream.sent.splice(0), [naws(90, 20)]);
  equal(await windowOf(watcher), "90x20 follow");
  equal(
    (await recorded(harness))
      .filter((event) => event.kind === "window")
      .map((event) => event.client),
    [undefined, { number: 1 }, undefined],
  );
});

test("a named client is attributed when it lends a size, commits a prompt, and sends GMCP", async () => {
  const harness = await new Harness(undefined, undefined, {
    follow: true,
    columns: 90,
    rows: 20,
  }).connect();
  await askSize(harness);
  harness.upstream.deliver(raw(gmcpOn));
  const { client, grant } = await controller(harness);
  await identify(client, "player", 1);
  client.send({ id: "resize", op: "resize", columns: 80, rows: 30 });
  equal(brief(await client.next()), "resized");
  harness.clock.advance(300);
  await harness.deliver("Name: ");
  const tail = harness.session.tail;
  if (tail === undefined) throw new Error("expected a tail");
  client.send({
    id: "commit",
    op: "commit",
    generation: tail.generation,
    revision: tail.revision,
  });
  equal(brief(await client.next()), "committed");
  client.send({ id: "gmcp", op: "gmcp", grant, package: "Core.Ping" });
  equal(await client.until("settled"), ["accepted", "settled"]);
  const requester = await harness.client();
  requester.send({ id: "close", op: "disconnect", generation: 1 });
  equal(brief(await requester.next()), "disconnecting");
  harness.upstream.finish();
  await within(harness.session.ended(), "upstream close");
  const events = (await recorded(harness)).filter(
    (event) =>
      (event.kind === "window" && event.lent) ||
      (event.kind === "line" && event.ending === "committed") ||
      (event.kind === "gmcp" && event.package === "Core.Ping") ||
      (event.kind === "connection" && event.state === "closed"),
  );
  equal(
    events.map((event) => [event.kind, event.client]),
    [
      ["window", { number: 1, name: "player" }],
      ["line", { number: 1, name: "player" }],
      ["gmcp", { number: 1, name: "player" }],
      ["connection", { number: 2 }],
    ],
  );
});

test("under fixed, a lent size is answered but never sent", async () => {
  const harness = await new Harness().connect();
  await askSize(harness);
  equal(harness.upstream.sent.splice(0), [naws(100, 24)]);
  const client = await harness.client();
  client.send({ id: "a", op: "acquire", takeover: false });
  equal(brief(await client.next()), "acquired");
  client.send({ id: "r", op: "resize", columns: 80, rows: 30 });
  equal(await client.next(), {
    v: 1,
    type: "resized",
    id: "r",
    applied: false,
  });
  client.send({ id: "w", op: "resize" });
  equal(brief(await client.next()), "resized");
  harness.clock.advance(300);
  await settle();
  equal([harness.upstream.sent, await windowOf(client)], [[], "100x24"]);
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
  // Asking for status is not taking part, so only the subscriber counts.
  equal(await count(stays), 1);
  leaves.leave();
  await settle();
  equal(await count(stays), 0);
  equal(leaves.closed, true);
});

test("a number is given only when a client takes part", async () => {
  const harness = await new Harness().connect();
  const roster = async (client: TestClient) => {
    client.send({ id: "s", op: "status" });
    const message = await client.next();
    return message.type === "status" && message.status.connected;
  };
  // Questions use no number up.
  const asking = await harness.client();
  asking.send({ id: "b", op: "sessions" });
  equal(brief(await asking.next()), "sessions");
  asking.send({ id: "h", op: "history", before: 2 });
  equal((await historyPage(asking)).items.length, 1);
  equal(await roster(asking), []);
  // Each request that takes part gives the next number at once, and only once.
  const takers: [string, object, string][] = [
    ["subscribe", { after: 0 }, "subscribed"],
    ["acquire", {}, "acquired"],
    ["commit", { generation: 1, revision: 99 }, "error c stale-tail"],
    ["resize", { columns: 80, rows: 24 }, "resized"],
    ["disconnect", { generation: 99 }, "error d not-connected"],
  ];
  const clients: TestClient[] = [];
  for (const [op, fields, answer] of takers) {
    const client = await harness.client();
    client.send({ id: op[0], op, ...fields });
    const found: string[] = [];
    while (!found.includes(answer)) found.push(brief(await client.next()));
    clients.push(client);
  }
  equal(
    ((await roster(asking)) || []).map(({ number }) => number),
    [1, 2, 3, 4, 5],
  );
  // The client in control learns its number from acquired, too.
  const taker = clients[1];
  taker?.send({ id: "again", op: "acquire", takeover: true });
  const acquired = await taker?.next();
  equal(acquired?.type === "acquired" && acquired.client, 2);
  await identify(clients[2] ?? asking, "committer", 3);
  const named = await harness.client();
  await identify(named, "named", 6);
  equal(
    ((await roster(asking)) || []).map(({ number }) => number),
    [1, 2, 3, 4, 5, 6],
  );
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

/** Connect, take control and return the grant. */
async function controller(harness: Harness, takeover = false) {
  const client = await harness.client();
  client.send({ id: "c", op: "acquire", takeover });
  const message = await client.next();
  if (message.type !== "acquired") throw new Error(brief(message));
  return { client, grant: message.grant };
}

/** Send commands and read that each was accepted. */
async function queue(client: TestClient, grant: number, ...texts: string[]) {
  for (const text of texts) {
    client.send({ id: text, op: "send", grant, text });
    equal(brief(await client.next()), "accepted");
  }
}

test("commands are acknowledged, recorded and sent in order", async () => {
  const harness = await new Harness().connect();
  const watcher = await harness.client();
  watcher.send({ id: "a", op: "subscribe" });
  await watcher.until("recording");
  const { client, grant } = await controller(harness);
  for (const text of ["north", "", "é"])
    client.send({ id: `s-${text}`, op: "send", grant, text });
  const answers: Message[] = [];
  while (answers.filter(({ type }) => type === "settled").length < 3)
    answers.push(await client.next());
  const of = (type: string) =>
    answers.flatMap((it) =>
      it.type === type && "seq" in it && "id" in it ? [[it.id, it.seq]] : [],
    );
  const wanted = [
    ["s-north", 3],
    ["s-", 4],
    ["s-é", 5],
  ];
  equal(of("accepted"), wanted);
  equal(of("settled"), wanted);
  equal(harness.upstream.sent, ["north\r\n", "\r\n", "\u00c3\u00a9\r\n"]);
  equal(brief(await watcher.next()), "2 control");
  const input = await watcher.next();
  equal(
    input.type === "event" &&
      input.event.kind === "input" && [
        "text" in input.event && input.event.text,
        input.event.grant,
        input.event.request,
      ],
    ["north", grant, "s-north"],
  );
});

test("only the holder can send, and only under its own grant", async () => {
  const harness = await new Harness().connect();
  const { client, grant } = await controller(harness);
  const other = await harness.client();
  const refused: [object, string][] = [
    [{ op: "acquire" }, "control-held"],
    [{ op: "send", grant, text: "x" }, "not-in-control"],
    [{ op: "release", grant }, "not-in-control"],
    [{ op: "send", text: "x" }, "bad-request"],
    [{ op: "acquire", takeover: 1 }, "bad-request"],
  ];
  for (const [request, code] of refused) {
    other.send({ id: "a", ...request });
    equal(brief(await other.next()), `error a ${code}`);
  }
  const bad: [object, string][] = [
    [{ grant: grant + 1, text: "x" }, "not-in-control"],
    [{ grant, text: "a\nb" }, "bad-request"],
    [{ grant, text: "x".repeat(5_000) }, "bad-request"],
    [{ grant, text: 1 }, "bad-request"],
    [{ grant, text: "x", causedBy: "1" }, "bad-request"],
    [{ grant, text: "x", causedBy: 999 }, "bad-position"],
  ];
  for (const [fields, code] of bad) {
    client.send({ id: "a", op: "send", ...fields });
    equal(brief(await client.next()), `error a ${code}`);
  }
  equal(harness.upstream.sent, []);

  client.send({ id: "a", op: "acquire" });
  const again = await client.next();
  equal(again.type === "acquired" && again.grant, grant, "the same grant");
  client.send({ id: "r", op: "release", grant });
  equal(brief(await client.next()), "released");
  client.send({ id: "a", op: "send", grant, text: "x" });
  equal(brief(await client.next()), "error a not-in-control");
  other.send({ id: "a", op: "acquire" });
  equal(brief(await other.next()), "acquired");
});

test("a takeover stops what the last holder still had queued", async () => {
  const harness = await new Harness().connect();
  const { client: paused, grant } = await controller(harness);
  harness.upstream.pause();
  await queue(paused, grant, "sending", "queued 1", "queued 2");
  // It reads nothing, as if suspended, and so cannot cooperate.
  const taker = await controller(harness, true);
  equal(taker.grant > grant, true);
  taker.client.send({
    id: "mine",
    op: "send",
    grant: taker.grant,
    text: "mine",
  });
  await settle();
  harness.upstream.resume();
  equal(await taker.client.until("settled"), ["accepted", "settled"]);
  equal(harness.upstream.sent, ["sending\r\n", "mine\r\n"]);

  // It resumes, not knowing yet, and tries to go on.
  paused.send({ id: "late", op: "send", grant, text: "late" });
  const found: Message[] = [];
  while (found.at(-1)?.type !== "error") found.push(await paused.next());
  equal(
    found.flatMap((it) => (it.type === "settled" ? [[it.id, it.outcome]] : [])),
    [
      ["sending", "written"],
      ["queued 1", "discarded"],
      ["queued 2", "discarded"],
    ],
  );
  equal(
    found.flatMap((it) => (it.type === "revoked" ? [[it.reason, it.by]] : [])),
    [["takeover", { number: 2 }]],
  );
  equal(brief(found.at(-1) as Message), "error late not-in-control");
  equal(harness.upstream.sent.length, 2);
});

test("discarded commands leave room for new ones", async () => {
  const harness = await new Harness().connect();
  const { client, grant } = await controller(harness);
  harness.upstream.pause();
  const long = (letter: string) =>
    Array.from({ length: 8 }, () => letter.repeat(4_000));
  await queue(client, grant, ...long("a").map((text) => text.slice(0, 120)));
  for (const text of long("a").slice(1)) {
    client.send({ id: "a", op: "send", grant, text });
    equal(brief(await client.next()), "accepted");
  }
  const taker = await controller(harness, true);
  harness.upstream.resume();
  await settle();
  harness.upstream.pause();
  for (const text of long("b")) {
    taker.client.send({ id: "b", op: "send", grant: taker.grant, text });
    equal(brief(await taker.client.next()), "accepted");
  }
});

test("control ends when its holder leaves or the connection does", async () => {
  const harness = await new Harness().connect();
  const first = await controller(harness);
  harness.upstream.pause();
  await queue(first.client, first.grant, "one", "two");
  first.client.leave();
  await settle();
  const { client, grant } = await controller(harness);
  harness.upstream.resume();
  await settle();
  equal(
    harness.upstream.sent,
    ["one\r\n", "two\r\n"],
    "leaving does not take back what was accepted",
  );

  harness.upstream.finish();
  const revoked = await client.next();
  equal(revoked, {
    ...{ v: 1, type: "revoked", grant },
    reason: "connection-ended",
  });
  client.send({ id: "a", op: "acquire" });
  equal(brief(await client.next()), "error a not-connected");
  harness.session.connect("fixture", 4000);
  await settle();
  client.send({ id: "a", op: "send", grant, text: "stale" });
  equal(brief(await client.next()), "error a not-in-control");
  client.send({ id: "c", op: "acquire" });
  const acquired = await client.next();
  equal(
    acquired.type === "acquired" && [
      acquired.grant > grant,
      acquired.generation,
    ],
    [true, 2],
  );
  equal(harness.upstream.sent.slice(2), [greeting]);
});

test("a command cut off by the end of the connection is not resent", async () => {
  const harness = await new Harness().connect();
  const { client, grant } = await controller(harness);
  harness.upstream.pause();
  await queue(client, grant, "cut", "waiting");
  harness.upstream.finish();
  await settle();
  const found: Message[] = [];
  while (found.filter(({ type }) => type === "settled").length < 2)
    found.push(await client.next());
  equal(
    found.flatMap((it) => (it.type === "settled" ? [it.outcome] : [])),
    ["uncertain", "discarded"],
  );
  harness.session.connect("fixture", 4000);
  await settle();
  harness.upstream.sent.length = 0;
  harness.upstream.resume();
  await settle();
  // Only the write that was already under way on the old connection, and the
  // start of the new one.
  equal(harness.upstream.sent, ["cut\r\n", greeting]);
});

test("a game that stops reading limits commands but stays connected", async () => {
  const harness = await new Harness().connect();
  const { client, grant } = await controller(harness);
  harness.upstream.pause();
  let accepted = 0;
  for (;;) {
    client.send({ id: "a", op: "send", grant, text: "x".repeat(4_000) });
    const answer = brief(await client.next());
    if (answer !== "accepted") {
      equal(answer, "error a backlog");
      break;
    }
    accepted++;
  }
  equal(accepted, 8);
  equal(harness.session.connection.name, "connected");
  harness.upstream.resume();
  equal((await client.until("settled")).length, 1);
});

test("a recognized prompt is committed once, ahead of its answer", async () => {
  const harness = await new Harness().connect();
  const { client, grant } = await controller(harness);
  client.send({ id: "a", op: "subscribe" });
  await client.until("recording");
  const tail = async () => {
    const message = await client.next();
    if (message.type !== "tail") throw new Error(brief(message));
    return message.tail;
  };
  await harness.deliver("Na");
  const early = await tail();
  await harness.deliver("me: ");
  const { generation, revision } = await tail();
  const commit = (fields: object) => {
    client.send({ id: "k", op: "commit", generation, revision, ...fields });
  };
  commit({ revision: early.revision });
  equal(brief(await client.next()), "error k stale-tail");
  commit({ generation: 2 });
  equal(brief(await client.next()), "error k stale-tail");
  commit({});
  const answers = [await client.next(), await client.next()];
  equal(answers.map(brief).sort(), ["3 line", "committed"]);
  const line = answers.find((it) => it.type === "event");
  equal(
    line?.type === "event" &&
      line.event.kind === "line" && [
        line.event.text,
        line.event.ending,
        line.event.client,
      ],
    ["Name: ", "committed", { number: 1 }],
  );
  commit({});
  equal(brief(await client.next()), "error k stale-tail", "once only");

  client.send({ id: "s", op: "send", grant, text: "me" });
  await settle();
  await harness.deliver("Hello\n");
  const rest = await client.until("5 line");
  equal(
    rest.filter((it) => /\d/.test(it)),
    ["4 input", "5 line"],
  );
});

test("a commit cannot divide a character or an escape sequence", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  client.send({ id: "a", op: "subscribe", after: 1 });
  await client.until("recording");
  for (const [part, rest] of [
    [[0xc3], [0xa9]],
    [
      [0x1b, 0x5b],
      [0x31, 0x6d],
    ],
  ] as const) {
    await harness.deliver("> ");
    const message = await client.next();
    if (message.type !== "tail") throw new Error(brief(message));
    const { generation, revision } = message.tail;
    harness.upstream.deliver(new Uint8Array(part));
    await settle();
    client.send({ id: "k", op: "commit", generation, revision });
    equal(brief(await client.next()), "error k stale-tail");
    harness.upstream.deliver(new Uint8Array([...rest, 10]));
    equal(brief(await client.next()).endsWith(" line"), true);
  }
});

test("a client can end the connection that it names", async () => {
  const harness = await new Harness().connect();
  const client = await harness.client();
  client.send({ id: "a", op: "disconnect", generation: 2 });
  equal(brief(await client.next()), "error a not-connected");
  client.send({ id: "a", op: "disconnect", generation: 1 });
  equal(brief(await client.next()), "disconnecting");
  harness.upstream.finish();
  await within(harness.session.ended(), "the end");
  client.send({ id: "a", op: "disconnect", generation: 1 });
  equal(brief(await client.next()), "error a not-connected");
});

test("replays send nothing, even while another client plays", async () => {
  const harness = await new Harness().connect();
  const { client, grant } = await controller(harness);
  const wanted: string[] = [];
  for (let round = 0; round < 50; round++) {
    client.send({ id: "s", op: "send", grant, text: `go ${round}` });
    wanted.push(`go ${round}\r\n`);
    equal((await client.until("settled")).length, 2);
    const reader = await harness.client();
    reader.send({ id: "a", op: "subscribe", after: 0 });
    await reader.until("live");
    reader.leave();
    await settle();
  }
  equal(harness.upstream.sent, wanted);
});

test("a message is one line whatever it contains", () => {
  const text = encodeMessage({
    type: "error",
    code: "bad-request",
    message: "a\nb\u2028",
  });
  equal(text.indexOf("\n"), text.length - 1);
});

const route = {
  name: "route",
  description: "Show the way to a place",
  parameters: [{ name: "place", type: "string", required: true, rest: true }],
};
const explore = {
  name: "explore",
  description: "Look at every room",
  mode: "task",
};

test("offers of commands are checked", () => {
  const request = (commands: unknown) => {
    try {
      const text = JSON.stringify({
        v: 1,
        id: "o",
        op: "offer-commands",
        commands,
      });
      const parsed = parseRequest(encoder.encode(text));
      return parsed.op === "offer-commands" && parsed.commands;
    } catch (error) {
      return error instanceof RequestError && error.code;
    }
  };
  equal(request([]), []);
  equal(request([route, explore]), [route, explore]);
  // What means nothing here is left out.
  equal(request([{ ...explore, mode: "quick", color: "red" }]), [
    { name: "explore", description: "Look at every room" },
  ]);
  const choice = { name: "way", description: "One", type: ["north", "south"] };
  equal(request([{ ...explore, parameters: [choice] }]), [
    {
      name: "explore",
      description: "Look at every room",
      parameters: [choice],
      mode: "task",
    },
  ]);
  const place = { name: "place", type: "string" };
  for (const invalid of [
    undefined,
    {},
    [null],
    [{ ...route, name: "Route" }],
    [{ ...route, name: "/route" }],
    [{ ...route, name: "r".repeat(33) }],
    [{ ...route, description: undefined }],
    [{ ...route, description: "two\nlines" }],
    [{ ...route, mode: "slow" }],
    [route, route],
    Array.from({ length: 33 }, (_, index) => ({ ...route, name: `r${index}` })),
    [{ ...route, parameters: [{ ...place, type: "place" }] }],
    [{ ...route, parameters: [{ ...place, type: [] }] }],
    [{ ...route, parameters: [{ ...place, type: ["a", "a"] }] }],
    [{ ...route, parameters: [{ ...place, required: 1 }] }],
    [{ ...route, parameters: [{ ...place, type: "number", rest: true }] }],
    [{ ...route, parameters: [place, place] }],
    // Nothing can follow the rest, and what is optional comes last.
    [{ ...route, parameters: [{ ...place, rest: true }, choice] }],
    [{ ...route, parameters: [place, { ...choice, required: true }] }],
    // Too much in all.
    Array.from({ length: 32 }, (_, index) => ({
      name: `r${index}`,
      description: "x".repeat(200),
      parameters: [
        { ...place, description: "y".repeat(200) },
        choice,
        {
          name: "z",
          type: "string",
          description: "z".repeat(200),
        },
      ],
    })),
  ])
    equal(request(invalid), "bad-request");
});

test("calls, replies and progress are bounded", () => {
  const code = (fields: object) => {
    try {
      const text = JSON.stringify({ v: 1, id: "c", ...fields });
      parseRequest(encoder.encode(text));
      return "ok";
    } catch (error) {
      return error instanceof RequestError && error.code;
    }
  };
  const call = { op: "call", to: 1, command: "route" };
  equal(code(call), "ok");
  equal(code({ ...call, arguments: { a: "x".repeat(8184) } }), "ok");
  equal(code({ ...call, timeoutMs: 600_000 }), "ok");
  const reply = { op: "reply", call: 1, outcome: "done", text: "" };
  equal(code({ ...reply, text: "one\ntwo", data: null }), "ok");
  for (const invalid of [
    { ...call, to: 0 },
    { ...call, command: 1 },
    { ...call, arguments: [] },
    { ...call, arguments: { a: "x".repeat(8185) } },
    { ...call, timeoutMs: 0 },
    { ...call, timeoutMs: 600_001 },
    { ...reply, outcome: "cancelled" },
    { ...reply, text: undefined },
    { ...reply, text: "\u001b[2J" },
    { ...reply, text: "x".repeat(5000), data: "y".repeat(5000) },
    { op: "progress", call: 1, text: "x".repeat(8193) },
    { op: "progress", call: 0, text: "" },
    { op: "cancel" },
  ])
    equal(code(invalid), "bad-request");
});

/** A provider with number 1, and a caller with number 2. */
async function callers(harness: Harness) {
  const provider = await harness.client();
  const caller = await harness.client();
  await identify(provider, "mapper", 1);
  await identify(caller, "player", 2);
  provider.send({ id: "o", op: "offer-commands", commands: [route, explore] });
  equal(await provider.next(), {
    v: 1,
    type: "commands-offered",
    id: "o",
    client: 1,
  });
  const call = async (command = "route", fields: object = {}) => {
    caller.send({ id: "c", op: "call", to: 1, command, ...fields });
    const called = await caller.next();
    if (called.type !== "called") throw new Error(brief(called));
    const received = await provider.next();
    if (received.type !== "call") throw new Error(brief(received));
    equal(received.call, called.call);
    return { number: called.call, received };
  };
  /** How many calls have a deadline. The session has timers of its own. */
  const others = harness.clock.pending;
  const deadlines = () => harness.clock.pending - others;
  return { provider, caller, call, deadlines };
}

test("offered commands reach those who watch, and go with their client", async () => {
  const harness = await new Harness().connect();
  const { provider, caller } = await callers(harness);
  const offers = async () => {
    const message = await caller.next();
    if (message.type !== "commands") throw new Error(brief(message));
    return message.clients.map(({ client, commands }) => [
      client.number,
      client.name,
      ...commands.map(({ name }) => name),
    ]);
  };
  const idle = await harness.client();
  idle.send({ id: "s", op: "subscribe", kinds: ["message"] });
  await idle.until("recording");
  const sub = { id: "s", op: "subscribe", kinds: ["message"], commands: true };
  caller.send(sub);
  equal(await caller.until("recording"), ["subscribed", "live", "recording"]);
  equal(await offers(), [[1, "mapper", "route", "explore"]]);

  provider.send({ id: "o", op: "offer-commands", commands: [route] });
  equal(brief(await provider.next()), "commands-offered");
  equal(await offers(), [[1, "mapper", "route"]]);
  caller.send({ id: "status", op: "status" });
  const status = await caller.next();
  if (status.type !== "status") throw new Error("missing status");
  equal(
    status.status.connected.map(({ number, commands }) => [number, commands]),
    [
      [1, ["route"]],
      [2, undefined],
      [3, undefined],
    ],
  );
  await identify(provider, "atlas", 1);
  equal(await offers(), [[1, "atlas", "route"]]);
  provider.send({ id: "o", op: "offer-commands", commands: [] });
  equal(brief(await provider.next()), "commands-offered");
  equal(await offers(), []);
  provider.send({ id: "o", op: "offer-commands", commands: [explore] });
  equal(brief(await provider.next()), "commands-offered");
  equal(await offers(), [[1, "atlas", "explore"]]);
  provider.leave();
  equal(await offers(), []);

  // Others are not told, and the history knows nothing of it.
  idle.send({ id: "u", op: "unsubscribe" });
  equal(brief(await idle.next()), "unsubscribed");
  idle.send({ ...sub, session: earlier });
  equal(brief(await idle.next()), "error s unknown-session");
  equal(
    (await recorded(harness)).some(({ kind }) => kind.startsWith("call")),
    false,
  );
  for (const client of [caller, idle]) client.leave();
});

test("a call reaches its provider, and the reply its caller", async () => {
  const harness = await new Harness().connect();
  const { provider, caller, call, deadlines } = await callers(harness);
  const place = { place: "Market Square" };
  const { number, received } = await call("route", { arguments: place });
  equal(received, {
    v: 1,
    type: "call",
    call: number,
    client: { number: 2, name: "player" },
    command: "route",
    arguments: place,
  });
  equal(deadlines(), 1);
  // Only those two have a part in it.
  caller.send({
    id: "r",
    op: "reply",
    call: number,
    outcome: "done",
    text: "",
  });
  equal(brief(await caller.next()), "error r unknown-call");
  provider.send({ id: "x", op: "cancel", call: number });
  equal(brief(await provider.next()), "error x unknown-call");

  provider.send({ id: "p", op: "progress", call: number, text: "Looking" });
  equal(brief(await provider.next()), "call-updated");
  equal(await caller.next(), {
    v: 1,
    type: "call-progress",
    call: number,
    text: "Looking",
  });
  const reply = { call: number, outcome: "done", text: "3 steps", data: [3] };
  provider.send({ id: "r", op: "reply", ...reply });
  equal(await provider.next(), {
    v: 1,
    type: "call-updated",
    id: "r",
    call: number,
  });
  equal(await caller.next(), { v: 1, type: "call-ended", ...reply });
  equal(deadlines(), 0);
  // It cannot end again.
  for (const op of ["reply", "progress"]) {
    provider.send({ id: "r", op, ...reply });
    equal(brief(await provider.next()), "error r unknown-call");
  }
  caller.send({ id: "x", op: "cancel", call: number });
  equal(brief(await caller.next()), "error x unknown-call");

  const [first, second] = (await recorded(harness)).slice(-2);
  equal(
    [first, second].map((event) => {
      const { kind, client } = event ?? {};
      return [kind, client?.name];
    }),
    [
      ["call", "player"],
      ["call-ended", "mapper"],
    ],
  );
  if (second?.kind !== "call-ended") throw new Error("missing end");
  equal([second.call, second.text, second.data], [number, "3 steps", [3]]);

  // Reading the history again calls nothing.
  provider.send({ id: "s", op: "subscribe", after: 0, kinds: ["call"] });
  equal(await provider.until("recording"), [
    "subscribed",
    `replay ${number} call`,
    "live",
    "recording",
  ]);
  equal(harness.upstream.sent, []);
  for (const client of [provider, caller]) client.leave();
});

test("a call that cannot be made says why", async () => {
  const harness = await new Harness().connect();
  const { provider, caller, call } = await callers(harness);
  const fails = async (fields: object, code: string) => {
    caller.send({ id: "c", op: "call", to: 1, command: "route", ...fields });
    equal(brief(await caller.next()), `error c ${code}`);
  };
  await fails({ to: 9 }, "unknown-client");
  await fails({ to: 2 }, "unknown-command");
  await fails({ command: "fly" }, "unknown-command");
  const open = [];
  for (let count = 0; count < 16; count++) open.push(await call());
  await fails({}, "too-many-calls");
  provider.send({
    id: "r",
    op: "reply",
    call: open[0]?.number,
    outcome: "failed",
    text: "No such place.",
  });
  equal(brief(await provider.next()), "call-updated");
  equal(brief(await caller.next()), "call-ended");
  await call();
  for (const client of [provider, caller]) client.leave();
});

test("a call ends when time runs out, on request, or when either end leaves", async () => {
  const harness = await new Harness().connect();
  const { provider, caller, call, deadlines } = await callers(harness);
  const ended = async () => {
    const message = await caller.next();
    return message.type === "call-ended" ? message.outcome : brief(message);
  };
  const stopped = async () => {
    const message = await provider.next();
    return message.type === "call-stopped" ? message.reason : brief(message);
  };
  await call();
  harness.clock.advance(29_999);
  await settle();
  harness.clock.advance(1);
  equal([await ended(), await stopped()], ["timed-out", "timed-out"]);
  // A task may take as long as it likes, unless the caller says otherwise.
  const task = await call("explore");
  harness.clock.advance(3_600_000);
  caller.send({ id: "x", op: "cancel", call: task.number });
  equal([await ended(), await stopped()], ["cancelled", "cancelled"]);
  equal(brief(await caller.next()), "call-updated");
  await call("explore", { timeoutMs: 5 });
  harness.clock.advance(5);
  equal([await ended(), await stopped()], ["timed-out", "timed-out"]);

  await call("explore");
  const other = await harness.client();
  other.send({ id: "c", op: "call", to: 1, command: "explore" });
  equal(brief(await other.next()), "called");
  equal(brief(await provider.next()), "call");
  other.leave();
  equal(await stopped(), "cancelled");
  provider.leave();
  equal(await ended(), "provider-left");
  await settle();
  equal(
    (await recorded(harness)).flatMap((event) =>
      event.kind === "call-ended"
        ? [[event.outcome, event.client?.number]]
        : [],
    ),
    [
      ["timed-out", undefined],
      ["cancelled", 2],
      ["timed-out", undefined],
      ["cancelled", 3],
      ["provider-left", 1],
    ],
  );
  equal(deadlines(), 0);
  caller.leave();
});

test("a slow caller gets only the latest progress, and the kernel stops cleanly", async () => {
  const harness = await new Harness().connect();
  const { provider, caller, call } = await callers(harness);
  const { number } = await call("explore");
  // The caller reads nothing while these arrive.
  for (let step = 1; step <= 300; step++) {
    provider.send({ id: "p", op: "progress", call: number, text: `${step}` });
    equal(brief(await provider.next()), "call-updated");
  }
  const texts: string[] = [];
  while (texts.at(-1) !== "300") {
    const message = await caller.next();
    if (message.type !== "call-progress") throw new Error(brief(message));
    texts.push(message.text);
  }
  equal(texts.length <= 3, true);
  // Open calls end in the history before it is closed.
  harness.service.endClients();
  equal(
    (await recorded(harness)).some(({ kind }) => kind === "call-ended"),
    true,
  );
  for (const client of [provider, caller]) client.leave();
});

test("completions are asked of the provider, and only the latest is open", async () => {
  const harness = await new Harness().connect();
  const { provider, caller, deadlines } = await callers(harness);
  const place = { name: "place", type: "string", completes: true };
  const commands = [{ ...route, parameters: [place] }, explore];
  provider.send({ id: "o", op: "offer-commands", commands });
  equal(brief(await provider.next()), "commands-offered");
  const question = { op: "complete", to: 1, command: "route" };
  const ask = async (id: string, text: string) => {
    caller.send({ id, ...question, parameter: "place", text });
    const asked = await provider.next();
    if (asked.type !== "complete") throw new Error(brief(asked));
    equal(
      [asked.command, asked.parameter, asked.text],
      ["route", "place", text],
    );
    return asked.completion;
  };
  const answered = async () => {
    const message = await caller.next();
    return message.type === "completions"
      ? [message.id, message.items]
      : brief(message);
  };
  const offer = async (completion: number, items: unknown) => {
    provider.send({ id: "a", op: "offer-completions", completion, items });
    return brief(await provider.next());
  };
  const items = [{ value: "Market Square", description: "area" }];
  equal(await offer(await ask("1", "mar"), items), "completions-offered");
  equal(await answered(), ["1", items]);

  const first = await ask("2", "m");
  const second = await ask("3", "ma");
  equal(await answered(), ["2", []]);
  equal(await offer(first, items), "error a unknown-completion");
  equal(deadlines(), 1);
  harness.clock.advance(300);
  equal(await answered(), ["3", []]);
  equal(await offer(second, items), "error a unknown-completion");

  const third = await ask("4", "");
  for (const bad of [
    {},
    [{}],
    [{ value: "" }],
    [{ value: "a\nb" }],
    [{ value: "a", description: 1 }],
    Array.from({ length: 21 }, () => ({ value: "a" })),
  ])
    equal(await offer(third, bad), "error a bad-request");
  for (const [fields, code] of [
    [{ to: 9 }, "unknown-client"],
    [{ command: "fly" }, "unknown-command"],
    [{ command: "explore" }, "bad-request"],
    [{ parameter: "other" }, "bad-request"],
    [{ text: "a\nb" }, "bad-request"],
  ] as const) {
    const base = { ...question, parameter: "place", text: "" };
    caller.send({ id: "x", ...base, ...fields });
    equal(await answered(), `error x ${code}`);
  }
  provider.leave();
  equal(await answered(), ["4", []]);
  equal(deadlines(), 0);
  equal(
    (await recorded(harness)).some(({ kind }) => kind.startsWith("call")),
    false,
  );
  caller.leave();
});

const walking = {
  title: "Route to the mill",
  state: "running",
  progress: { done: 3, total: 37, unit: "steps" },
  fields: [{ label: "From", value: "the plains" }],
  text: "Next: go north",
};

/** A client that has activities, and one that asks about them. */
async function workers(harness: Harness) {
  const owner = await harness.client();
  const other = await harness.client();
  await identify(owner, "mapper", 1);
  await identify(other, "player", 2);
  const ask = async (client: TestClient, op: string, fields: object) => {
    client.send({ id: "a", op, ...fields });
    const answer = await client.next();
    return answer.type === "activity-started" ||
      answer.type === "activity-updated"
      ? `${answer.type} ${answer.activity}`
      : brief(answer);
  };
  const start = async (fields: object = {}) => {
    const content = { type: "route", status: walking, ...fields };
    const answer = await ask(owner, "start-activity", content);
    const [, number] = /^activity-started (\d+)$/.exec(answer) ?? [];
    if (number === undefined) throw new Error(answer);
    return Number(number);
  };
  return { owner, other, ask, start };
}

/** The numbers of the events on who has control. */
const controlEvents = async (harness: Harness) =>
  (await recorded(harness)).flatMap(({ kind, seq }) =>
    kind === "control" ? [seq] : [],
  );

const activityEvents = async (harness: Harness) =>
  (await recorded(harness)).filter(({ kind }) => kind.startsWith("activity"));

test("an activity is recorded from its start to its end", async () => {
  const harness = await new Harness().connect();
  const { owner, other, ask, start } = await workers(harness);
  const others = harness.clock.pending;
  const activity = await start({ causedBy: 1 });
  const lost = { title: "Route to the mill", state: "attention" };
  equal(
    await ask(owner, "update-activity", { activity, status: lost }),
    `activity-updated ${activity}`,
  );
  const said = {
    causedBy: activity,
    ...{ summary: "arrived", reason: "all 37 steps" },
    data: { code: "arrived", at: [1, null] },
  };
  const end = { activity, outcome: "done", ...said };
  equal(await ask(owner, "end-activity", end), `activity-updated ${activity}`);
  // It ends only once, and nothing follows.
  for (const [op, fields] of [
    ["end-activity", end],
    ["update-activity", { activity, status: lost }],
    ["stop-activity", { activity }],
  ] as const)
    equal(await ask(owner, op, fields), "error a unknown-activity");
  equal(harness.clock.pending, others);
  const client = { number: 1, name: "mapper" };
  const isWhole = true;
  equal(
    (await activityEvents(harness)).map(
      ({ v, session, seq, time, generation, ...body }) => {
        return {
          ...body,
          isWhole: [v, session, seq, time, generation].every(Boolean),
        };
      },
    ),
    [
      {
        kind: "activity",
        client,
        type: "route",
        causedBy: 1,
        status: walking,
        isWhole,
      },
      { kind: "activity-updated", client, activity, status: lost, isWhole },
      {
        kind: "activity-ended",
        client,
        activity,
        title: "Route to the mill",
        outcome: "done",
        ...said,
        isWhole,
      },
    ],
  );
  owner.leave();
  other.leave();
});

test("only the owner changes an activity, and it ends when the owner leaves", async () => {
  const harness = await new Harness().connect();
  const { owner, other, ask, start } = await workers(harness);
  const activity = await start();
  equal(
    await ask(other, "update-activity", { activity, status: walking }),
    "error a unknown-activity",
  );
  equal(
    await ask(other, "end-activity", { activity, outcome: "done" }),
    "error a unknown-activity",
  );
  other.send({
    id: "s",
    op: "subscribe",
    kinds: ["activity-ended", "client"],
  });
  await other.until("recording");
  owner.leave();
  const ended = await other.next();
  if (ended.type !== "event" || ended.event.kind !== "activity-ended")
    throw new Error(brief(ended));
  equal(
    [ended.event.activity, ended.event.outcome, ended.event.client.name],
    [activity, "client-left", "mapper"],
  );
  equal("causedBy" in ended.event || "data" in ended.event, false);
  // It ends before its owner is recorded as gone.
  const left = await other.next();
  equal(left.type === "event" && left.event.kind, "client");
  equal(
    await ask(other, "stop-activity", { activity }),
    "error a unknown-activity",
  );
  other.leave();
});

test("anyone can ask for a stop, which is up to the owner", async () => {
  const harness = await new Harness().connect();
  const { owner, other, ask, start } = await workers(harness);
  const activity = await start();
  const reason = "enough";
  const stop = { activity, reason };
  equal(
    await ask(other, "stop-activity", stop),
    `activity-updated ${activity}`,
  );
  const asked = (await activityEvents(harness)).at(-1);
  equal(asked?.kind, "activity-stop");
  equal(await owner.next(), {
    v: 1,
    type: "activity-stop",
    seq: asked?.seq,
    client: { number: 2, name: "player" },
    ...stop,
  });
  // The owner knows, so it hears of it once. It can still go on for a while.
  equal(
    await ask(other, "stop-activity", stop),
    `activity-updated ${activity}`,
  );
  equal(
    await ask(owner, "update-activity", { activity, status: walking }),
    `activity-updated ${activity}`,
  );
  other.send({ id: "s", op: "subscribe", activities: true });
  await other.until("live");
  let running = await other.next();
  while (running.type !== "activities") running = await other.next();
  equal(running.activities, [
    {
      activity,
      client: { number: 1, name: "mapper" },
      type: "route",
      status: walking,
      stopping: true,
    },
  ]);
  equal(
    await ask(owner, "end-activity", { activity, outcome: "stopped" }),
    `activity-updated ${activity}`,
  );
  equal(
    (await activityEvents(harness)).map(({ kind }) => kind),
    ["activity", "activity-stop", "activity-updated", "activity-ended"],
  );
  owner.leave();
  other.leave();
});

test("who joins gets what is running once, and then each event once", async () => {
  const harness = await new Harness().connect();
  const { owner, other, ask, start } = await workers(harness);
  const ended = await start();
  await ask(owner, "end-activity", { activity: ended, outcome: "done" });
  const activity = await start();
  const at = (done: number) => ({
    ...walking,
    progress: { ...walking.progress, done },
  });
  await ask(owner, "update-activity", { activity, status: at(4) });
  // Whatever kinds are asked for, and without crowding out the last of them.
  const kinds = ["client"];
  other.send({ id: "s", op: "subscribe", kinds, last: 1, activities: true });
  const first = async () => {
    for (;;) {
      const message = await other.next();
      if (message.type === "activities") return message.activities;
      if (message.type === "event") equal(message.event.kind, "client");
    }
  };
  equal(
    (await first()).map(({ activity, status }) => [
      activity,
      status.progress?.done,
    ]),
    [[activity, 4]],
  );
  await ask(owner, "update-activity", { activity, status: at(5) });
  await ask(owner, "update-activity", { activity, status: at(6) });
  await ask(owner, "end-activity", { activity, outcome: "failed" });
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const message = await other.next();
    if (message.type !== "event") throw new Error(brief(message));
    const { event } = message;
    seen.push(
      event.kind === "activity-updated"
        ? event.status.progress?.done
        : event.kind,
    );
  }
  equal(seen, [5, 6, "activity-ended"]);
  owner.leave();
  other.leave();
});

test("activities are limited in number, rate and form", async () => {
  const harness = await new Harness().connect();
  const { owner, other, ask, start } = await workers(harness);
  const activity = await start();
  for (let i = 0; i < 3; i++) await start();
  const content = { type: "route", status: walking };
  equal(
    await ask(owner, "start-activity", content),
    "error a too-many-activities",
  );
  // The others have a limit of their own.
  equal(
    /^activity-started/.test(await ask(other, "start-activity", content)),
    true,
  );
  const update = (status: unknown = walking) =>
    ask(owner, "update-activity", { activity, status });
  for (let i = 0; i < 10; i++)
    equal(await update(), `activity-updated ${activity}`);
  equal(await update(), "error a too-many-updates");
  harness.clock.advance(1_000);
  equal(await update(), `activity-updated ${activity}`);

  const title = "a";
  for (const status of [
    null,
    [],
    {},
    { title: "" },
    { title: "a\nb" },
    { title: "a\u001b[1m" },
    { title: "a".repeat(201) },
    { title, state: "asleep" },
    { title, text: 1 },
    { title, progress: 3 },
    { title, progress: { done: -1 } },
    { title, progress: { done: 0.5 } },
    { title, progress: { done: 3, total: 2 } },
    { title, progress: { done: 1, unit: "" } },
    { title, fields: {} },
    { title, fields: [{ label: "a" }] },
    { title, fields: Array(7).fill({ label: "a", value: "b" }) },
    // Each part is short enough, but not all of them together.
    {
      title,
      fields: Array(6).fill({ label: "a", value: "\u{1f600}".repeat(200) }),
    },
  ])
    equal(await update(status), "error a bad-request", JSON.stringify(status));
  for (const [op, fields] of [
    ["start-activity", { ...content, type: "A route" }],
    ["start-activity", { ...content, causedBy: 0 }],
    ["update-activity", { status: walking }],
    ["end-activity", { activity, outcome: "client-left" }],
    ["end-activity", { activity, outcome: "done", summary: "a\nb" }],
    ["end-activity", { activity, outcome: "done", causedBy: 0 }],
    ["end-activity", { activity, outcome: "done", causedBy: "1" }],
    // With its quotes, one byte too many.
    ["end-activity", { activity, outcome: "done", data: "a".repeat(4_095) }],
    ["stop-activity", { activity, reason: "" }],
  ] as const)
    equal(await ask(owner, op, fields), "error a bad-request");
  equal(
    await ask(other, "start-activity", { ...content, causedBy: 1_000_000 }),
    "error a bad-position",
  );
  const early = { activity, outcome: "done", causedBy: 1_000_000 };
  equal(await ask(owner, "end-activity", early), "error a bad-position");
  // What nobody knows is left out, and what can be missing may be.
  equal(await update({ title, color: "red" }), `activity-updated ${activity}`);
  const last = (await activityEvents(harness)).at(-1);
  equal(last?.kind === "activity-updated" && last.status, {
    title,
    state: "running",
  });
  // After all that was refused, it still runs. Null is a value, too.
  const data = "a".repeat(4_094);
  for (const [i, value] of [data, null].entries()) {
    const ending = i === 0 ? activity : activity + 1;
    const end = { activity: ending, outcome: "done", data: value };
    equal(await ask(owner, "end-activity", end), `activity-updated ${ending}`);
    const ended = (await activityEvents(harness)).at(-1);
    equal(ended?.kind === "activity-ended" && ended.data, value);
  }
  owner.leave();
  other.leave();
});

test("an unknown delivery option cannot keep a v1 message out of history", async () => {
  const harness = await new Harness().connect();
  const sender = await harness.client();
  const recipient = await harness.client();
  await identify(recipient, "viewer", 1);
  const before = harness.session.latest;
  const request = {
    op: "message",
    to: 1,
    topic: "view",
    futureTransient: true,
  };
  sender.send({ ...request, id: "data", data: { value: 1 } });
  equal(brief(await sender.next()), "error data bad-request");
  equal(harness.session.latest, before);
  sender.send({ ...request, id: "text", text: "snapshot" });
  const ack = await sender.next();
  if (ack.type !== "posted") throw new Error(brief(ack));
  equal(ack.seq, before + 1);
  recipient.send({
    id: "read",
    op: "subscribe",
    after: before,
    kinds: ["message"],
  });
  equal(await recipient.until("live"), [
    "subscribed",
    `replay ${ack.seq} message`,
    "live",
  ]);
  const event = (await recorded(harness)).at(-1);
  equal(event?.kind === "message" && [event.seq, event.text, event.to], [
    ack.seq,
    "snapshot",
    1,
  ]);
  sender.leave();
  recipient.leave();
});

test("a v1 status check cannot reserve control for a later takeover", async () => {
  const harness = await new Harness().connect();
  const first = await controller(harness);
  const borrower = await harness.client();
  borrower.send({ id: "check", op: "status" });
  const checked = await borrower.next();
  if (checked.type !== "status") throw new Error(brief(checked));
  equal(checked.status.connected.find((c) => c.controlling)?.number, 1);

  const second = await controller(harness, true);
  equal(brief(await first.client.next()), "revoked");
  borrower.send({ id: "safe", op: "acquire" });
  equal(brief(await borrower.next()), "error safe control-held");
  // An unsupported precondition is silently ignored by the old parser.
  borrower.send({
    id: "unsafe",
    op: "acquire",
    takeover: true,
    futureHolder: 1,
  });
  equal(brief(await borrower.next()), "acquired");
  const revoked = await second.client.next();
  equal(revoked.type === "revoked" && [revoked.grant, revoked.reason], [
    second.grant,
    "takeover",
  ]);
  equal(harness.upstream.sent, []);
  first.client.leave();
  second.client.leave();
  borrower.leave();
});

test("replaying its own calls and stops gives a provider evidence only", async () => {
  const harness = await new Harness().connect();
  const { provider, caller, call } = await callers(harness);
  const { number } = await call();
  provider.send({
    id: "start",
    op: "start-activity",
    type: "route",
    status: walking,
    causedBy: number,
  });
  const begun = await provider.next();
  if (begun.type !== "activity-started") throw new Error(brief(begun));
  const { activity } = begun;
  provider.send({
    id: "reply",
    op: "reply",
    call: number,
    outcome: "done",
    text: "Started",
  });
  equal(brief(await provider.next()), "call-updated");
  equal(brief(await caller.next()), "call-ended");
  caller.send({ id: "stop", op: "stop-activity", activity });
  equal(brief(await caller.next()), "activity-updated");
  equal(brief(await provider.next()), "activity-stop");
  const through = harness.session.latest;
  provider.send({
    id: "read",
    op: "subscribe",
    after: 0,
    kinds: ["call", "activity-stop"],
  });
  equal(await provider.until("recording"), [
    "subscribed",
    `replay ${number} call`,
    `replay ${through} activity-stop`,
    "live",
    "recording",
  ]);
  // A fresh request is a barrier for any extra notifications.
  provider.send({ id: "barrier", op: "status" });
  equal(brief(await provider.next()), "status");
  equal(harness.session.latest, through);
  equal(harness.upstream.sent, []);
  provider.leave();
  caller.leave();
});

const watchViews = {
  op: "subscribe",
  id: "watch",
  ephemeral: true,
  kinds: ["message"],
  topics: ["view"],
};
const view = {
  op: "message",
  id: "f",
  to: 1,
  topic: "view.grid",
  ephemeral: true,
  data: null,
};

test("ephemeral delivery is explicit, directed and live only", async () => {
  const h = await new Harness().connect();
  const a = await h.client(),
    b = await h.client(),
    sender = await h.client();
  const post = async (fields: object = {}) => {
    sender.send({ ...view, ...fields });
    return brief(await sender.next());
  };
  equal(await post(), "error f unknown-client");
  a.send(watchViews);
  equal(brief(await a.next()), "subscribed");
  equal(await post(), "error f not-ready");
  equal(await a.until("recording"), ["live", "recording"]);
  b.send({ op: "subscribe", id: "legacy" });
  await b.until("recording");
  equal(await post({ to: 2 }), "error f not-ready");
  equal(await post({ topic: "viewer" }), "error f not-ready");
  const before = await recorded(h);
  for (const data of [null, false, 0, {}, [], "", "é".repeat(65535)]) {
    equal(await post({ data }), "queued");
    equal(await a.next(), {
      v: 1,
      type: "ephemeral",
      client: { number: 3 },
      to: 1,
      topic: "view.grid",
      data,
    });
  }
  for (const fields of [
    { data: undefined },
    { data: "a".repeat(131071) },
    { to: "all" },
    { text: "oops" },
    { replyTo: 1 },
    { ephemeral: false },
    { ephemeral: 0 },
    { ephemeral: undefined, text: "oops" },
  ])
    equal(await post(fields), "error f bad-request");
  equal(await recorded(h), before);
  equal(h.upstream.sent, []);
  sender.send({ op: "get-event", id: "one", seq: 2 });
  equal(brief(await sender.next()), "error one bad-position");
  sender.send({
    op: "message",
    id: "m",
    to: "broadcast",
    topic: "view",
    text: "kept",
  });
  equal(await sender.next(), { v: 1, type: "posted", id: "m", seq: 2 });
  for (const peer of [a, b]) equal(brief(await peer.next()), "2 message");
  sender.send({ op: "history", id: "h", before: 3, kinds: ["message"] });
  equal(
    (await historyPage(sender)).items.map((item) =>
      item.type === "event" ? item.event.seq : item.type,
    ),
    [2],
  );
  for (const kinds of [["line"], ["message"]]) {
    a.send({ op: "unsubscribe", id: "end" });
    equal(brief(await a.next()), "unsubscribed");
    equal(await post(), "error f not-ready");
    a.send({ ...watchViews, kinds, after: 1 });
    equal(await a.until("recording"), [
      "subscribed",
      ...(kinds[0] === "message" ? ["replay 2 message"] : []),
      "live",
      "recording",
    ]);
    await settle();
    equal(
      await post(),
      kinds[0] === "message" ? "queued" : "error f not-ready",
    );
  }
  equal(brief(await a.next()), "ephemeral");
  a.leave();
  await settle();
  const replacement = await h.client();
  replacement.send(watchViews);
  await replacement.until("recording");
  equal(await post(), "error f unknown-client");
});

test("ephemeral bytes count through write completion, failure and disconnect", async () => {
  const h = await new Harness().connect();
  const sender = await h.client();
  const peers: TestClient[] = [];
  for (let i = 0; i < 22; i++) {
    const peer = await h.client();
    peers.push(peer);
    peer.send(watchViews);
    await peer.until("recording");
  }
  const post = async (to: number) => {
    sender.send({ ...view, to, data: "x".repeat(131070) });
    return brief(await sender.next());
  };
  // 31 full payloads plus envelopes fit each peer. 127 fit globally.
  for (let to = 1; to <= 5; to++) {
    for (let i = 0; i < (to === 5 ? 3 : 31); i++)
      equal(await post(to), "queued");
    if (to === 1) equal(await post(to), "error f backlog");
  }
  equal(await post(22), "error f backlog");
  const first = peers[0],
    second = peers[1];
  if (!first || !second) throw new Error("missing peers");
  equal(brief(await first.next()), "ephemeral");
  await settle();
  equal(await post(22), "queued");
  equal(await post(22), "error f backlog");
  second.leave();
  await settle();
  equal(await post(2), "error f unknown-client");
  equal(await post(22), "queued");
  equal(await post(22), "queued");
  equal(h.session.latest, 1);
  for (const peer of peers) peer.leave();
  await settle();
});

test("saturating disposable writes leaves revocation available", async () => {
  const h = await new Harness().connect();
  const peer = await h.client(),
    sender = await h.client();
  peer.send(watchViews);
  await peer.until("recording");
  peer.send({ op: "acquire", id: "control" });
  equal(brief(await peer.next()), "acquired");
  for (let i = 0; i < 257; i++) {
    sender.send(view);
    equal(brief(await sender.next()), i === 256 ? "error f backlog" : "queued");
  }
  sender.send({ op: "acquire", id: "take", takeover: true });
  equal(brief(await sender.next()), "acquired");
  for (let i = 0; i < 256; i++) equal(brief(await peer.next()), "ephemeral");
  equal(brief(await peer.next()), "revoked");
  sender.send(view);
  equal(brief(await sender.next()), "queued");
  equal(brief(await peer.next()), "ephemeral");
});

test("broadcast counts only matching live peers, skips slow readers and excludes its author", async () => {
  const h = await new Harness().connect();
  const sender = await h.client(),
    healthy = await h.client(),
    slow = await h.client(),
    other = await h.client();
  const send = async (
    accepted: number,
    skipped: number,
    data: unknown = null,
  ) => {
    sender.send({ ...view, to: "broadcast", data });
    equal(await sender.next(), {
      v: 1,
      type: "queued",
      id: "f",
      accepted,
      skipped,
    });
  };
  sender.send(watchViews);
  await sender.until("recording");
  other.send({ ...watchViews, topics: ["viewer"] });
  await other.until("recording");
  healthy.send({ ...watchViews, after: 0 });
  equal(brief(await healthy.next()), "subscribed");
  await send(0, 0);
  await healthy.until("recording");
  slow.send(watchViews);
  await slow.until("recording");
  await settle();
  for (let i = 0; i < 31; i++) {
    await send(2, 0, "x".repeat(131070));
    equal(brief(await healthy.next()), "ephemeral");
  }
  await send(1, 1, "x".repeat(131070));
  equal(brief(await healthy.next()), "ephemeral");
  slow.leave();
  await settle();
  await send(1, 0);
  equal(await healthy.next(), {
    v: 1,
    type: "ephemeral",
    client: { number: 1 },
    to: "broadcast",
    topic: "view.grid",
    data: null,
  });
  healthy.send({ op: "unsubscribe", id: "u" });
  equal(brief(await healthy.next()), "unsubscribed");
  await send(0, 0);
  equal(h.session.latest, 1);
  const closing = h.session.close();
  h.upstream.finish();
  await closing;
  const stopping = h.service.stop();
  for (const peer of [sender, healthy, other])
    equal(await peer.until("bye"), ["bye"]);
  await within(stopping, "stopping");
});

test("broadcast rotates admission at the shared byte ceiling", async () => {
  const h = await new Harness().connect();
  const sender = await h.client(),
    peers: TestClient[] = [];
  for (let i = 0; i < 22; i++) {
    const peer = await h.client();
    peers.push(peer);
    peer.send(watchViews);
    await peer.until("recording");
  }
  await settle();
  for (const accepted of [22, 22, 22, 22, 22, 17, 0]) {
    sender.send({ ...view, to: "broadcast", data: "x".repeat(131070) });
    equal(await sender.next(), {
      v: 1,
      type: "queued",
      id: "f",
      accepted,
      skipped: 22 - accepted,
    });
  }
  // The sixth pass starts at index five. A status reply marks the queue end.
  for (const [index, peer] of peers.entries()) {
    peer.send({ op: "status", id: "s" });
    equal(await peer.until("status"), [
      ...Array<string>(index >= 5 && index <= 21 ? 6 : 5).fill("ephemeral"),
      "status",
    ]);
  }
  sender.send({ ...view, to: "broadcast", data: "x".repeat(131070) });
  equal(await sender.next(), {
    v: 1,
    type: "queued",
    id: "f",
    accepted: 22,
    skipped: 0,
  });
  for (const peer of peers) peer.leave();
  await settle();
});

async function acquireNumber(client: TestClient, fields: object = {}) {
  client.send({ op: "acquire", id: "a", ...fields });
  const answer = await client.next();
  if (answer.type !== "acquired") throw new Error(brief(answer));
  return answer.grant;
}

test("only the controller's live call carries its original grant", async () => {
  const h = await new Harness().connect();
  const { provider, caller, call } = await callers(h);
  equal((await call()).received.callerGrant, undefined);
  const original = await acquireNumber(caller);
  const { received } = await call();
  equal(received.callerGrant, original);
  equal(
    (await recorded(h)).some((event) => "callerGrant" in event),
    false,
  );
  const next = await acquireNumber(provider, {
    takeover: true,
    expectedGrant: received.callerGrant,
  });
  equal(next, original + 1);
  equal(brief(await caller.next()), "revoked");
  equal((await call()).received.callerGrant, undefined);
  const latest = h.session.latest;
  equal(
    await acquireNumber(provider, { takeover: true, expectedGrant: next }),
    next,
  );
  equal(h.session.latest, latest);
  provider.leave();
  await settle();
  equal(h.session.control.isHeld, false);
  equal(h.upstream.sent, []);
});

for (const race of [
  "intervening client",
  "vacant",
  "same client again",
  "already holding",
  "wrong number",
]) {
  test(
    "expectedGrant refuses a changed authority with no effects: " + race,
    async () => {
      const h = await new Harness().connect();
      const { provider, caller, call } = await callers(h);
      const original = await acquireNumber(caller);
      const { received } = await call();
      equal(received.callerGrant, original);
      let survivor: TestClient | undefined = caller;
      let current = original;
      if (race === "intervening client" || race === "already holding") {
        survivor = race === "already holding" ? provider : await h.client();
        current = await acquireNumber(survivor, { takeover: true });
        equal(brief(await caller.next()), "revoked");
      } else if (race !== "wrong number") {
        caller.send({ id: "r", op: "release", grant: original });
        equal(brief(await caller.next()), "released");
        if (race === "vacant") survivor = undefined;
        else current = await acquireNumber(caller);
      }
      const before = await recorded(h);
      const holder = h.session.control.holder;
      const status = async () => {
        provider.send({ id: "s", op: "status" });
        const msg = await provider.next();
        if (msg.type !== "status") throw new Error(brief(msg));
        return [msg.status.connected, msg.status.window];
      };
      const state = await status();
      provider.send({
        id: "borrow",
        op: "acquire",
        takeover: true,
        expectedGrant:
          race === "wrong number" ? original + 1 : received.callerGrant,
      });
      equal(brief(await provider.next()), "error borrow grant-changed");
      equal(h.session.control.holder === holder, true);
      equal(await status(), state);
      equal(await recorded(h), before);
      equal(h.upstream.sent, []);
      if (survivor) equal(await acquireNumber(survivor), current);
      else equal(h.session.control.isHeld, false);
      const another = await controller(h, true);
      equal(another.grant, current + 1);
    },
  );
}

test("a refused conditional takeover preserves commands in flight and queued", async () => {
  const h = await new Harness().connect();
  const { client, grant } = await controller(h);
  const other = await h.client();
  h.upstream.pause();
  await queue(client, grant, "one", "two");
  const before = h.session.latest;
  other.send({
    id: "b",
    op: "acquire",
    takeover: true,
    expectedGrant: grant + 1,
  });
  equal(brief(await other.next()), "error b grant-changed");
  equal(h.session.latest, before);
  h.upstream.resume();
  for (const id of ["one", "two"]) {
    const msg = await client.next();
    equal(msg.type === "settled" && [msg.id, msg.outcome], [id, "written"]);
  }
  equal(h.upstream.sent, ["one\r\n", "two\r\n"]);
});

test("invalid expected grants cannot become ordinary takeovers", async () => {
  const h = await new Harness().connect();
  const { client, grant } = await controller(h);
  const other = await h.client();
  for (const fields of [
    { expectedGrant: grant },
    { takeover: false, expectedGrant: grant },
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null, true, "1"].map(
      (expectedGrant) => ({ takeover: true, expectedGrant }),
    ),
  ]) {
    other.send({ op: "acquire", id: "bad", ...fields });
    equal(brief(await other.next()), "error bad bad-request");
  }
  equal(await acquireNumber(client), grant);
});

for (const end of ["cancel", "timeout", "caller left"])
  test("ending a call leaves an acquired loan intact: " + end, async () => {
    const h = await new Harness().connect();
    const { provider, caller, call } = await callers(h);
    const first = await acquireNumber(caller);
    const { number } = await call("explore", { timeoutMs: 5000 });
    const grant = await acquireNumber(provider, {
      takeover: true,
      expectedGrant: first,
    });
    equal(brief(await caller.next()), "revoked");
    if (end === "caller left") caller.leave();
    else if (end === "timeout") h.clock.advance(5000);
    else caller.send({ op: "cancel", id: "cancel", call: number });
    equal(brief(await provider.next()), "call-stopped");
    h.clock.advance(11000);
    provider.send({
      id: "late",
      op: "reply",
      call: number,
      outcome: "done",
      text: "",
    });
    equal(brief(await provider.next()), "error late unknown-call");
    equal(await acquireNumber(provider), grant);
    equal(h.upstream.sent, []);
  });
test("voluntary release preserves work waiting behind the upstream writer", async () => {
  const h = await new Harness().connect();
  const { client, grant } = await controller(h);
  h.upstream.pause();
  await queue(client, grant, "sending", "queued");
  client.send({ op: "release", id: "r", grant });
  equal(brief(await client.next()), "released");
  h.upstream.resume();
  await settle();
  equal(h.upstream.sent, ["sending\r\n", "queued\r\n"]);
});
async function leased() {
  const h = await new Harness().connect();
  const { client: player, grant: first } = await controller(h);
  const client = await h.client();
  const grant = await acquireNumber(client, {
    expectedGrant: first,
    takeover: true,
    lease: true,
  });
  equal(brief(await player.next()), "revoked");
  return { h, player, client, grant };
}
test("a lease expires behind a stalled writer, preserving only in-flight input", async () => {
  const { h, client, grant, player } = await leased();
  h.upstream.pause();
  await queue(client, grant, "first", "second", "third");
  h.clock.advance(10000);
  equal(brief(await client.next()), "challenge");
  const lost = await client.next();
  equal(lost.type === "revoked" && [lost.reason, lost.seq], [
    "lease-expired",
    (await controlEvents(h)).at(-1),
  ]);
  await acquireNumber(player);
  h.upstream.resume();
  for (const outcome of ["written", "discarded", "discarded"]) {
    const message = await client.next();
    equal(message.type === "settled" && message.outcome, outcome);
  }
  equal(h.upstream.sent, ["first\r\n"]);
  client.send({ id: "late", op: "send", grant, text: "again" });
  equal(brief(await client.next()), "error late not-in-control");
});
test("only the challenged owner can renew once before expiry", async () => {
  const { h, client, grant, player } = await leased();
  const latest = h.session.latest;
  h.clock.advance(9999);
  const ping = await client.next();
  if (ping.type !== "challenge") throw new Error(brief(ping));
  const renew = { op: "renew", grant, nonce: ping.nonce, id: "r" };
  player.send(renew);
  equal(brief(await player.next()), "error r not-in-control");
  client.send(renew);
  equal(brief(await client.next()), "renewed");
  client.send(renew);
  equal(brief(await client.next()), "error r not-in-control");
  h.clock.advance(9999);
  equal(brief(await client.next()), "challenge");
  equal(h.session.latest, latest);
  h.clock.advance(1);
  equal(brief(await client.next()), "revoked");
  client.send(renew);
  equal(brief(await client.next()), "error r not-in-control");
  equal(h.session.latest, latest + 1);
});
test("takeover cancels a pending heartbeat without expiring the successor", async () => {
  const { h, client, player } = await leased();
  h.clock.advance(2000);
  equal(brief(await client.next()), "challenge");
  const next = await acquireNumber(player, { takeover: true });
  equal(brief(await client.next()), "revoked");
  h.clock.advance(60000);
  equal(await acquireNumber(player), next);
});
test("malformed lease requests cannot change the holder", async () => {
  const h = await new Harness().connect();
  const { client, grant } = await controller(h);
  const other = await h.client();
  for (const fields of [
    { lease: true },
    { lease: false, expectedGrant: grant },
    { lease: 1, expectedGrant: grant },
  ]) {
    other.send({ op: "acquire", id: "a", takeover: true, ...fields });
    equal(brief(await other.next()), "error a bad-request");
  }
  equal(await acquireNumber(client), grant);
});
test("an overdue renewal cannot win against a delayed timer", async () => {
  const { h, client, grant, player } = await leased();
  h.clock.advance(2000);
  const ping = await client.next();
  if (ping.type !== "challenge") throw new Error(brief(ping));
  Object.defineProperty(h.clock, "now", { value: 10000 });
  client.send({ op: "renew", id: "r", grant, nonce: ping.nonce });
  equal(brief(await client.next()), "revoked");
  equal(brief(await client.next()), "error r not-in-control");
  await acquireNumber(player);
});
test("writing status requests without draining a challenge never renews", async () => {
  const { h, client, player } = await leased();
  h.clock.advance(2000);
  client.send({ op: "status", id: "still-writing" });
  await settle();
  h.clock.advance(8000);
  await acquireNumber(player);
  equal(brief(await client.next()), "challenge");
  equal(brief(await client.next()), "status");
  equal(brief(await client.next()), "revoked");
});
test("departure of a leased holder discards waiting input", async () => {
  const { h, client, grant, player } = await leased();
  h.upstream.pause();
  await queue(client, grant, "sending", "waiting");
  client.leave();
  await settle();
  await acquireNumber(player);
  h.upstream.resume();
  await settle();
  equal(h.upstream.sent, ["sending\r\n"]);
});
await runSuite();
