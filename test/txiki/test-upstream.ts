import { dialTcp } from "../../src/runtime/tcp.ts";
import type { ByteStreams, Dial } from "../../src/transport/upstream.ts";
import { dialogue } from "./dialogue.ts";
import { FixtureServer } from "./fixture-server.ts";
import { Recorder } from "./recorder.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** Nothing on this Mac answers at 127.0.0.2, so an attempt stays pending. */
const unanswered = "127.0.0.2";

async function connected(recorder = new Recorder()) {
  const server = await FixtureServer.listen();
  const generation = recorder.upstream.connect("127.0.0.1", server.port);
  const connection = await server.accept();
  await recorder.state("1 connected");
  return { recorder, server, generation, connection };
}

/** A connection whose streams the test controls directly. */
function fakeDial() {
  const closed = Promise.withResolvers<undefined>();
  const opened = Promise.withResolvers<ByteStreams>();
  const writes: { text: string; finish: () => void }[] = [];
  let incoming: ReadableStreamDefaultController<Uint8Array> | undefined;
  const dial: Dial = {
    opened: opened.promise,
    closed: closed.promise,
    close: () => {
      closed.resolve(undefined);
    },
  };
  const streams: ByteStreams = {
    readable: new ReadableStream({
      start: (controller) => {
        incoming = controller;
      },
    }),
    writable: new WritableStream({
      write: (chunk) =>
        new Promise<void>((finish) => {
          writes.push({ text: text(chunk), finish });
        }),
    }),
  };
  return {
    dial,
    writes,
    open: () => {
      opened.resolve(streams);
    },
    deliver: (data: string) => incoming?.enqueue(bytes(data)),
  };
}

/** Let every promise callback that is already due run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

test("the synthetic session crosses intact, one byte at a time", async () => {
  const { recorder, server, generation, connection } = await connected();
  const sent: number[] = [];
  for (const { from, bytes: data } of dialogue) {
    if (from === "server") {
      for (const byte of data) {
        await connection.send(new Uint8Array([byte]));
        sent.push(byte);
        await recorder.bytes(1, sent.length);
      }
    } else {
      equal(await recorder.upstream.write(generation, data), "written");
      equal([...(await connection.receive(data.length))], [...data]);
    }
  }
  await connection.close();
  await recorder.state("1 closed");
  equal(recorder.received.get(1), sent);
  equal(recorder.states, [
    "1 connecting",
    "1 connected",
    "1 closing",
    "1 closed remote",
  ]);
  equal(recorder.clock.pending, 0);
  await server.close();
});

test("concurrent writes arrive in order", async () => {
  const { recorder, server, generation, connection } = await connected();
  const lines = Array.from({ length: 200 }, (_, index) => `line ${index}\r\n`);
  const buffer = new Uint8Array(16);
  const outcomes = lines.map((line) => {
    // Reusing one buffer shows that each write keeps its own copy.
    const { written } = new TextEncoder().encodeInto(line, buffer);
    return recorder.upstream.write(generation, buffer.subarray(0, written));
  });
  const expected = lines.join("");
  equal(text(await connection.receive(expected.length)), expected);
  equal(new Set(await Promise.all(outcomes)).size, 1);
  recorder.upstream.close();
  await connection.drain();
  await connection.close();
  await recorder.state("1 closed requested");
  await server.close();
});

test("close() sends what is queued and keeps reading until the end", async () => {
  const { recorder, server, generation, connection } = await connected();
  const outcome = recorder.upstream.write(generation, bytes("quit\r\n"));
  recorder.upstream.close();
  recorder.upstream.close();
  equal(await recorder.upstream.write(generation, bytes("late")), "discarded");
  equal(await outcome, "written");
  equal(await connection.drain(), 6);
  await connection.send(bytes("Bye."));
  await connection.close();
  await recorder.state("1 closed requested");
  equal(text(new Uint8Array(recorder.received.get(1) ?? [])), "Bye.");
  equal(recorder.clock.pending, 0);
  await server.close();
});

test("close() gives up at the deadline if the server lingers", async () => {
  const { recorder, server, connection } = await connected();
  recorder.upstream.close();
  equal(await connection.drain(), 0);
  recorder.clock.advance(1_999);
  await settle();
  equal(recorder.states.at(-1), "1 closing");
  recorder.clock.advance(1);
  await recorder.state("1 closed requested");
  await connection.close();
  await server.close();
});

test("a server that stops reading overflows the queue", async () => {
  const { recorder, server, generation, connection } = await connected();
  const block = new Uint8Array(16 * 1024);
  const outcomes: Promise<string>[] = [];
  for (let count = 0; count < 2_000; count++) {
    if (recorder.upstream.state.name !== "connected") break;
    const outcome = recorder.upstream.write(generation, block);
    outcomes.push(outcome);
    await Promise.race([outcome, settle()]);
  }
  await recorder.state("1 closed write-overflow");
  const results = await within(Promise.all(outcomes), "every outcome");
  const count = (name: string) => results.filter((it) => it === name).length;
  equal(count("uncertain"), 1, "only the write in flight is uncertain");
  // Three more were queued, and the last did not fit.
  equal(count("discarded"), 4);
  equal(results.slice(-5)[0], "uncertain");
  equal(recorder.clock.pending, 0);
  await connection.close();
  await server.close();
});

test("a refused connection reports why", async () => {
  const server = await FixtureServer.listen();
  await server.close();
  const recorder = new Recorder();
  recorder.upstream.connect("127.0.0.1", server.port);
  await recorder.state("1 closed connect-failed");
  const { state } = recorder.upstream;
  const message =
    state.name === "closed" && state.cause.kind === "connect-failed"
      ? state.cause.message
      : "";
  equal(message.includes("127.0.0.1: ECONNREFUSED"), true, message);
  equal(recorder.clock.pending, 0);
});

test("each resolved address is tried in turn", async () => {
  // The fixture listens only on 127.0.0.1, so ::1 refuses.
  const recorder = new Recorder({
    dial: (host, port) =>
      dialTcp(host, port, () => Promise.resolve(["::1", "127.0.0.1"])),
  });
  const server = await FixtureServer.listen();
  recorder.upstream.connect("two.example", server.port);
  const connection = await server.accept();
  await recorder.state("1 connected");
  await connection.close();
  await recorder.state("1 closed remote");
  await server.close();

  recorder.upstream.connect("two.example", server.port);
  await recorder.state("2 closed connect-failed");
  const { state } = recorder.upstream;
  equal(state.name === "closed" && state.cause, {
    kind: "connect-failed",
    message: [
      "::1: ECONNREFUSED: connection refused",
      "127.0.0.1: ECONNREFUSED: connection refused",
    ].join("; "),
  });
});

test("the system resolver finds localhost", async () => {
  const server = await FixtureServer.listen();
  const recorder = new Recorder();
  recorder.upstream.connect("localhost", server.port);
  const connection = await server.accept();
  await connection.close();
  await recorder.state("1 closed remote");
  await server.close();
});

test("an unanswered attempt times out", async () => {
  const recorder = new Recorder();
  recorder.upstream.connect(unanswered, 9);
  await settle();
  recorder.clock.advance(9_999);
  equal(recorder.states, ["1 connecting"]);
  recorder.clock.advance(1);
  await recorder.state("1 closed connect-timeout");
  equal(recorder.clock.pending, 0);
});

test("close() cancels an attempt, even during name lookup", async () => {
  const recorder = new Recorder();
  for (const wait of [false, true]) {
    const generation = recorder.upstream.connect(unanswered, 9);
    if (wait) await settle();
    recorder.upstream.close();
    await recorder.state(`${generation} closed cancelled`);
  }
  equal(recorder.clock.pending, 0);
});

test("connect() is refused until the last connection is closed", async () => {
  const { recorder, server, connection } = await connected();
  let message = "";
  try {
    recorder.upstream.connect("127.0.0.1", server.port);
  } catch (error) {
    message = (error as Error).message;
  }
  equal(message, "cannot connect while connected");
  equal(recorder.upstream.generation, 1);
  await connection.close();
  await recorder.state("1 closed remote");
  await server.close();
});

test("a delayed write never reaches the replacement connection", async () => {
  const fakes = [fakeDial(), fakeDial()] as const;
  let dialled = 0;
  const recorder = new Recorder({
    dial: () => {
      const fake = fakes[dialled++];
      if (fake === undefined) throw new Error("dialled too often");
      return fake.dial;
    },
    maximumQueuedBytes: 10,
  });
  const { upstream } = recorder;
  const [first, second] = fakes;

  upstream.connect("first", 1);
  first.open();
  await recorder.state("1 connected");
  const inFlight = upstream.write(1, bytes("north"));
  const queued = upstream.write(1, bytes("south"));
  const overflow = upstream.write(1, bytes("x"));
  equal(await Promise.all([inFlight, queued, overflow]), [
    "uncertain",
    "discarded",
    "discarded",
  ]);
  await recorder.state("1 closed write-overflow");

  upstream.connect("second", 2);
  second.open();
  await recorder.state("2 connected");
  // The old socket now finishes its write and delivers its last bytes.
  first.writes[0]?.finish();
  first.deliver("stale");
  equal(await upstream.write(1, bytes("stale")), "discarded");
  const fresh = upstream.write(2, bytes("look"));
  await settle();
  second.writes[0]?.finish();
  equal(await fresh, "written");
  equal(
    first.writes.map((write) => write.text),
    ["north"],
  );
  equal(
    second.writes.map((write) => write.text),
    ["look"],
  );
  equal(recorder.received.size, 0);
});

test("an attempt that opens after its timeout stays dead", async () => {
  const fake = fakeDial();
  const recorder = new Recorder({ dial: () => fake.dial });
  recorder.upstream.connect("slow", 1);
  recorder.clock.advance(10_000);
  await recorder.state("1 closed connect-timeout");
  fake.open();
  await settle();
  equal(recorder.states.at(-1), "1 closed connect-timeout");
  equal(recorder.upstream.state.name, "closed");
});

await runSuite();
