import { ManualClock } from "./manual-clock.ts";
import { systemClock } from "../../src/clock.ts";
import { dialTcp } from "../../src/runtime/tcp.ts";
import { defaultDescription } from "../../src/telnet/description.ts";
import type { SessionEvent } from "../../src/session/event.ts";
import type { WindowPolicy } from "../../src/session/window.ts";
import { newSessionId } from "../../src/session/identity.ts";
import { originalText } from "../../src/session/styled-text.ts";
import { eventCost, MemoryJournal } from "../../src/session/journal.ts";
import {
  keepaliveMilliseconds,
  maximumCommandBytes,
  Session,
} from "../../src/session/session.ts";
import type { Dialer } from "../../src/transport/upstream.ts";
import { JsonlStore } from "../../src/storage/jsonl.ts";
import { dialogue, expectedRecord, greeting } from "./dialogue.ts";
import { FixtureServer, type FixtureConnection } from "./fixture-server.ts";
import { scriptedDial } from "./scripted-dial.ts";
import { MemoryFiles } from "./memory-files.ts";
import { wire } from "./transcript.ts";
import { everyOption } from "./seams.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const helloData = JSON.stringify({
  client: "Skeria",
  version: defaultDescription.version,
});
const supportsData = JSON.stringify(defaultDescription.gmcpPackages);
const introduction = [
  ...wire(255, 250, 201, "Core.Hello ", helloData, 255, 240),
  ...wire(255, 250, 201, "Core.Supports.Set ", supportsData, 255, 240),
];
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** A session recording into a journal that can be awaited. */
class Harness {
  readonly journal = new MemoryJournal();
  readonly session: Session;
  /** Every unfinished line, as it was published. */
  readonly tails: string[] = [];
  dials = 0;
  time = Date.UTC(2026, 0, 1);
  #changed = Promise.withResolvers<undefined>();

  constructor(
    dial: Dialer = dialTcp,
    description = defaultDescription,
    window?: WindowPolicy,
  ) {
    this.session = new Session({
      description,
      ...(window !== undefined && { window }),
      id: "run-1",
      clock: systemClock,
      now: () => this.time++,
      dial: (host, port) => {
        this.dials++;
        return dial(host, port);
      },
      record: (event) => {
        this.journal.append(event);
        this.#notify();
      },
      tail: ({ text: unfinished }) => {
        this.tails.push(unfinished);
        this.#notify();
      },
    });
  }

  #notify(): void {
    this.#changed.resolve(undefined);
    this.#changed = Promise.withResolvers<undefined>();
  }

  events(after = 0): SessionEvent[] {
    return Array.from(this.journal.replay(after), (item) => {
      if (item.type === "gap") throw new Error("unexpected gap");
      return item.event;
    });
  }

  async until(condition: () => boolean, what: string): Promise<void> {
    while (!condition()) await within(this.#changed.promise, what);
  }

  /** Wait for this text to arrive as a finished line. */
  async line(wanted: string): Promise<void> {
    await this.until(
      () =>
        this.events().some((it) => it.kind === "line" && it.text === wanted),
      wanted,
    );
  }

  /** Wait for this text to be published as the unfinished line. */
  async tail(wanted: string): Promise<void> {
    await this.until(() => this.tails.at(-1) === wanted, wanted);
  }

  async closed(): Promise<void> {
    await this.until(() => this.session.state.name === "closed", "closed");
  }
}

/** Accept the kernel's connection, which begins with an announcement. */
async function accept(server: FixtureServer) {
  const connection = await server.accept();
  equal(
    [...(await connection.receive(greeting.bytes.length))],
    [...greeting.bytes],
  );
  return connection;
}

async function connected(harness = new Harness()) {
  const server = await FixtureServer.listen();
  const generation = harness.session.connect("127.0.0.1", server.port);
  const connection = await accept(server);
  await harness.until(
    () => harness.session.state.name === "connected",
    "connected",
  );
  return { harness, server, connection, generation };
}

/** One event in the form used by the specification. */
function brief(event: SessionEvent): string[] {
  switch (event.kind) {
    case "line":
      return ["line", event.ending, event.text];
    case "option":
      return [
        "option",
        `${event.side} ${event.option} ${event.enabled ? "on" : "off"}`,
      ];
    case "input":
      return "text" in event ? ["input", event.text] : ["input"];
    case "connection":
      return ["connection", event.state === "open" ? "open" : event.cause.kind];
    case "input-failed":
      return ["input-failed", `${event.input} ${event.outcome}`];
    case "charset":
      return ["charset", event.charset];
    case "gmcp":
      return ["gmcp", event.direction, event.package];
    case "control":
      return ["control", `${event.state} ${event.grant}`];
    case "window":
      return [
        "window",
        `${event.columns}x${event.rows}${event.lent ? " lent" : ""}`,
      ];
    case "client":
      return ["client", event.state, event.client.name];
    case "annotation":
      return ["annotation", String(event.target), event.topic];
    case "call":
      return ["call", event.command];
    case "call-ended":
      return ["call-ended", String(event.call), event.outcome];
    case "activity":
      return ["activity", event.type];
    case "activity-updated":
    case "activity-stop":
      return [event.kind, String(event.activity)];
    case "activity-ended":
      return ["activity-ended", String(event.activity), event.outcome];
    case "message":
      return ["message", event.topic, event.text];
    case "diagnostic":
      return ["diagnostic", event.message];
  }
}

const summarize = (events: SessionEvent[]) => events.map(brief);

/**
 * Play the server's side of the dialogue, and send each command once the
 * session has recorded everything specified to come before it.
 */
async function playDialogue(connection: FixtureConnection, harness: Harness) {
  const received: number[] = [];
  let inputs = 0;
  for (const { from, bytes: data } of dialogue) {
    if (from === "server") {
      await connection.send(data);
      continue;
    }
    if (from === "client") {
      await harness.until(() => readyForInput(harness, inputs), "the prompt");
      inputs++;
      harness.session.send(text(data.slice(0, -2)));
    }
    const got = await connection.receive(data.length);
    equal([...got], [...data]);
    received.push(...got);
  }
  return received;
}

/** Whether all that precedes this input has arrived. */
function readyForInput(harness: Harness, input: number): boolean {
  const positions = expectedRecord.flatMap(([kind], index) =>
    kind === "input" ? [index] : [],
  );
  const before = expectedRecord.slice(0, positions[input]);
  // The first prompt has no mark, so it is only the tail at this point.
  if (input === 0 && harness.tails.at(-1) !== "Name: ") return false;
  return JSON.stringify(summarize(harness.events())) === JSON.stringify(before);
}

/** Let every read that is already due be processed. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The server's bytes between commands, and the commands. */
const runs: { server: number[]; command?: string }[] = [{ server: [] }];
for (const { from, bytes: data } of dialogue) {
  const run = runs.at(-1);
  if (run === undefined) throw new Error("no run");
  if (from === "server") run.server.push(...data);
  if (from !== "client") continue;
  run.command = text(data.slice(0, -2));
  runs.push({ server: [] });
}

async function recordOf(
  divide: (data: Uint8Array, run: number) => Uint8Array[],
): Promise<string[][]> {
  const scripted = scriptedDial();
  const harness = new Harness(scripted.dial);
  harness.session.connect("fixture", 1);
  for (const [index, { server, command }] of runs.entries()) {
    for (const piece of divide(new Uint8Array(server), index))
      if (piece.length > 0) scripted.deliver(piece);
    await settle();
    if (command !== undefined) harness.session.send(command);
  }
  scripted.finish();
  await harness.closed();
  return summarize(harness.events());
}

test("the record is identical wherever reads are split", async () => {
  const bytewise = (data: Uint8Array) =>
    Array.from(data, (byte) => new Uint8Array([byte]));
  equal(await recordOf(bytewise), expectedRecord, "bytewise");
  for (const [target, { server }] of runs.entries())
    for (let at = 0; at <= server.length; at++)
      equal(
        await recordOf((data, run) =>
          run === target ? [data.subarray(0, at), data.subarray(at)] : [data],
        ),
        expectedRecord,
        `run ${target} split at ${at}`,
      );
});

test("the tail is published live but enters the history only when whole", async () => {
  const { harness, server, connection } = await connected();
  await connection.send(bytes("Welcome.\r\nNa"));
  await harness.tail("Na");
  await connection.send(bytes("me: "));
  await harness.tail("Name: ");
  // A read that leaves the tail alone does not announce it again.
  await connection.send(new Uint8Array([255, 251, 200]));
  equal([...(await connection.receive(3))], [255, 254, 200]);
  equal(harness.tails, ["Na", "Name: "]);
  equal(summarize(harness.events()), [
    ["connection", "open"],
    ["line", "newline", "Welcome."],
  ]);

  await connection.send(new Uint8Array([255, 249]));
  await harness.line("Name: ");
  // The same text again is a new tail, not a repeat.
  await connection.send(bytes("Name: "));
  await harness.until(() => harness.tails.length === 3, "the second prompt");
  equal(harness.tails, ["Na", "Name: ", "Name: "]);
  equal(harness.journal.latest, 3);
  // So is one that replaces it within a single read.
  await connection.send(bytes("\r\nName: "));
  await harness.until(() => harness.tails.length === 4, "the third prompt");
  await connection.close();
  await harness.closed();
  equal(summarize(harness.events(2)), [
    ["line", "ga", "Name: "],
    ["line", "newline", "Name: "],
    ["line", "closed", "Name: "],
    ["connection", "remote"],
  ]);
  await server.close();
});

test("a command never divides a line, whose time shows it came first", async () => {
  const { harness, server, connection } = await connected();
  const { session } = harness;
  await connection.send(bytes("You wal"));
  await harness.tail("You wal");
  session.send("north");
  session.send("south");
  equal(harness.tails.at(-1), "You wal", "the tail is still there");
  await connection.send(bytes("k north.\r\nName: "));
  await harness.tail("Name: ");
  session.send("tester");
  await connection.send(bytes("\r\n"));
  await harness.line("Name: ");
  const events = harness.events(1);
  equal(summarize(events), [
    ["input", "north"],
    ["input", "south"],
    ["line", "newline", "You walk north."],
    ["input", "tester"],
    ["line", "newline", "Name: "],
  ]);
  const order = events.toSorted((a, b) => (a.time < b.time ? -1 : 1));
  equal(
    order.map(({ seq }) => seq - 2),
    [2, 0, 1, 4, 3],
    "by time, each line precedes the commands sent during it",
  );
  await connection.receive(22);
  await connection.close();
  await harness.closed();
  await server.close();
});

test("the tail never ends inside an escape sequence", async () => {
  const scripted = scriptedDial();
  const harness = new Harness(scripted.dial);
  harness.session.connect("fixture", 1);
  await settle();
  harness.time = 1_000;
  for (const piece of ["\u001b[3", "2mNa", "me:\u001b[", "0m \u001b[1\n"]) {
    scripted.deliver(bytes(piece));
    await settle();
  }
  equal(harness.tails, ["Na", "Name:"]);
  equal(summarize(harness.events(1)), [["line", "newline", "Name: "]]);
  const [line] = harness.events(1);
  equal(
    line?.kind === "line" && originalText(line),
    "\u001b[32mName:\u001b[0m \u001b[1",
  );
  equal(line?.time, new Date(1_000).toISOString(), "dated by the first byte");
  equal(harness.session.tail, undefined);
  scripted.deliver(bytes("> "));
  await settle();
  const {
    session,
    generation,
    revision,
    text: last,
  } = harness.session.tail ?? {};
  equal([session, generation, revision, last], ["run-1", 1, 3, "> "]);
  scripted.finish();
  await harness.closed();
  equal(harness.session.tail, undefined);
});

test("a line is dated by its first byte, even part of a character", async () => {
  const scripted = scriptedDial();
  const harness = new Harness(scripted.dial);
  harness.session.connect("fixture", 1);
  await settle();
  const starts: Record<string, number> = {};
  const read = async (now: number, ...data: number[]) => {
    harness.time = now;
    scripted.deliver(new Uint8Array(data));
    await settle();
  };
  await read(1_000, 0x61, 13, 10, 0xc3); // "a", then half of "é"
  await read(2_000, 0xa9);
  await read(3_000, 255, 249); // GA
  await read(4_000, 255, 251, 1); // A control is not part of a line.
  await read(5_000, 0x62);
  await read(6_000, 13, 10);
  // Neither kind of line ending starts the line after it.
  await read(7_000, 0x63, 13, 10);
  await read(8_000, 0x64, 10, 13);
  await read(9_000, 0x65, 10);
  for (const event of harness.events())
    if (event.kind === "line") starts[event.text] = Date.parse(event.time);
  equal(starts, {
    a: 1_000,
    é: 1_000,
    b: 5_000,
    c: 7_000,
    d: 8_000,
    e: 9_000,
  });
  scripted.finish();
  await harness.closed();
});

test("the synthetic session is recorded as specified", async () => {
  const { harness, server, connection } = await connected();
  const upstream = await playDialogue(connection, harness);
  await connection.close();
  await harness.closed();
  const events = harness.events();
  equal(summarize(events), expectedRecord);
  const styled = events.find(
    (it) => it.kind === "line" && it.text === "North Road",
  );
  equal(styled?.kind === "line" && styled.spans, [
    { start: 0, end: 10, style: { foreground: 2 } },
  ]);
  equal(
    styled?.kind === "line" && originalText(styled),
    "\u001b[32mNorth Road\u001b[0m",
  );

  // It reads back from storage as the same events.
  const id = newSessionId(0);
  const store = new JsonlStore(new MemoryFiles(), "/history");
  const own = events.map((event) => ({ ...event, session: id }));
  await store
    .create({ id, name: "fixture", started: "" })
    .append(own.map((event) => ({ type: "event", event })));
  const stored: unknown[] = [];
  for await (const item of store.read(id, 0)) stored.push(item);
  equal(
    stored,
    own.map((event) => ({ type: "event", event })),
  );
  equal(
    events.map(({ seq }) => seq),
    events.map((_, index) => index + 1),
  );
  equal(new Set(events.map(({ generation }) => generation)).size, 1);
  equal(events[0], {
    v: 1,
    session: "run-1",
    seq: 1,
    time: "2026-01-01T00:00:00.000Z",
    generation: 1,
    kind: "connection",
    state: "open",
    host: "127.0.0.1",
    port: server.port,
  });

  // The server received the password, and the record never did.
  const secret = "synthetic-pass";
  equal(text(new Uint8Array(upstream)).includes(secret), true);
  equal(JSON.stringify(events).includes(secret), false);

  // Replay from the start, from the first prompt and from the end.
  const prompt = events.findIndex(
    (it) => it.kind === "line" && it.ending === "ga",
  );
  for (const after of [0, prompt + 1, events.length])
    equal(harness.events(after), events.slice(after));
  equal(harness.dials, 1);
  equal(harness.session.state.name, "closed");
  await server.close();
});

test("replay during live play writes nothing to the server", async () => {
  const { harness, server, connection } = await connected();
  const { session } = harness;
  for (const line of ["north", "south"]) session.send(line);
  equal(text(await connection.receive(14)), "north\r\nsouth\r\n");
  for (let count = 0; count < 100; count++) harness.events();
  session.send("look");
  // Anything the replays had written would arrive ahead of this.
  equal(text(await connection.receive(6)), "look\r\n");
  session.disconnect();
  equal(await connection.drain(), 0);
  await connection.close();
  await harness.closed();
  equal(harness.dials, 1);
  await server.close();
});

test("input and output interleave in one unbroken sequence", async () => {
  const { harness, server, connection } = await connected();
  const rounds = 200;
  const serving = (async () => {
    for (let round = 0; round < rounds; round++) {
      await connection.send(bytes("A crow caws.\r\n"));
      const line = text(
        await connection.receive(`go ${100 + round}\r\n`.length),
      );
      await connection.send(bytes(`You ${line}`));
    }
  })();
  for (let round = 0; round < rounds; round++) {
    const result = harness.session.send(`go ${100 + round}`);
    equal(result.accepted, true);
    if (round % 7 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await serving;
  await harness.line(`You go ${99 + rounds}`);

  const events = harness.events();
  const inputs = new Map<string, number>();
  const heard = new Map<string, number>();
  for (const [index, event] of events.entries()) {
    equal(event.seq, index + 1);
    if (event.kind === "input" && "text" in event)
      inputs.set(event.text, event.seq);
    if (event.kind !== "line") continue;
    equal(event.ending, "newline", event.text);
    heard.set(event.text.replace("You ", ""), event.seq);
  }
  for (const [line, seq] of inputs)
    equal(seq < (heard.get(line) ?? 0), true, line);
  equal(inputs.size, rounds);
  await connection.close();
  await harness.closed();
  await server.close();
});

test("a reconnection is visible and starts with fresh state", async () => {
  const { harness, server, connection } = await connected();
  const { session } = harness;
  // Leave the first connection with ECHO on and a character unfinished.
  await connection.send(new Uint8Array([255, 251, 1, 0x61, 0xc3]));
  await harness.tail("a");
  session.send("hidden");
  // Closing with unread data could reset the connection instead.
  await connection.receive(8);
  await connection.close();
  await harness.closed();
  equal(session.send("lost"), { accepted: false, reason: "not-connected" });

  equal(session.connect("127.0.0.1", server.port), 2);
  const second = await accept(server);
  await second.send(new Uint8Array([0xa9, 0x62]));
  await harness.tail("\ufffdb");
  session.send("shown");
  session.disconnect();
  await second.drain();
  await second.close();
  await harness.closed();

  const events = harness.events();
  const of = (wanted: number) =>
    summarize(events.filter(({ generation }) => generation === wanted));
  equal(of(1), [
    ["connection", "open"],
    ["option", "remote 1 on"],
    ["input"],
    ["line", "closed", "a\ufffd"],
    ["connection", "remote"],
  ]);
  equal(of(2), [
    ["connection", "open"],
    ["input", "shown"],
    ["line", "closed", "\ufffdb"],
    ["connection", "requested"],
  ]);
  equal(
    events.map(({ seq }) => seq),
    events.map((_, index) => index + 1),
  );
  await server.close();
});

test("commands that were not fully sent are recorded as failed", async () => {
  const { harness, server, connection } = await connected();
  const { session } = harness;
  const line = "x".repeat(4_000);
  const outcomes: Promise<string>[] = [];
  // The server never reads, so commands are refused before the queue is full.
  while (session.state.name === "connected") {
    const result = session.send(line);
    if (!result.accepted) {
      equal(result.reason, "backlog");
      break;
    }
    outcomes.push(result.outcome);
    await Promise.race([
      result.outcome,
      new Promise((resolve) => setTimeout(resolve, 5)),
    ]);
  }
  equal(session.state.name, "connected");
  session.disconnect();
  await harness.closed();
  const results = await Promise.all(outcomes);
  const events = harness.events();
  const inputs = events.filter(({ kind }) => kind === "input");
  equal(inputs.length, results.length);
  const expected = inputs.flatMap(({ seq }, index) =>
    results[index] === "written" ? [] : [[seq, results[index]]],
  );
  equal(
    events.flatMap((event) =>
      event.kind === "input-failed" ? [[event.input, event.outcome]] : [],
    ),
    expected,
  );
  equal(expected[0]?.[1], "uncertain");
  equal(
    expected.slice(1).every(([, outcome]) => outcome === "discarded"),
    true,
  );
  equal(summarize(events).at(-1), ["connection", "requested"]);
  await connection.close();
  await server.close();
});

test("a line cannot be committed while more of it waits for room", async () => {
  const upstream = scriptedDial();
  const room = Promise.withResolvers<undefined>();
  let isFull = true;
  const lines: string[] = [];
  const session = new Session({
    id: "s",
    dial: upstream.dial,
    clock: new ManualClock(),
    now: () => 0,
    record: (event) => {
      if (event.kind === "line")
        lines.push(`${event.text.length} ${event.ending}`);
    },
    tail: () => undefined,
    room: () => (isFull ? room.promise : undefined),
  });
  session.connect("fixture", 1);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 2));
  const commit = () => session.commit(1, session.tail?.revision ?? 0);
  await settle();
  upstream.deliver(new TextEncoder().encode(`${"x".repeat(5_000)}\n> `));
  await settle();
  equal(session.tail?.text.length, 4_096);
  equal(commit(), undefined);
  isFull = false;
  room.resolve(undefined);
  await settle();
  equal(typeof commit(), "number");
  equal(lines, ["5000 newline", "2 committed"]);
});

/** A session on a scripted connection, past the opening announcement. */
async function quietSession() {
  const upstream = scriptedDial();
  const clock = new ManualClock();
  let events = 0;
  const session = new Session({
    id: "run-1",
    dial: upstream.dial,
    clock,
    now: () => 0,
    record: () => {
      events++;
    },
    tail: () => undefined,
  });
  session.connect("fixture", 1);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 2));
  await settle();
  upstream.sent.length = 0;
  const pass = async (milliseconds = keepaliveMilliseconds) => {
    clock.advance(milliseconds);
    await settle();
    return upstream.sent.splice(0);
  };
  return { upstream, clock, session, settle, pass, count: () => events };
}

const nop = "\u00ff\u00f1";

test("a Telnet server is sent a NOP every minute, which is not recorded", async () => {
  const { upstream, clock, session, settle, pass, count } =
    await quietSession();
  // WONT for an option that is off already asks for no answer.
  upstream.deliver(new Uint8Array([255, 252, 99]));
  await settle();
  const before = count();
  equal(await pass(keepaliveMilliseconds - 1), []);
  equal(await pass(1), [nop]);
  equal(await pass(), [nop]);
  equal(count(), before);

  upstream.finish();
  session.disconnect();
  await settle();
  equal([session.state.name, clock.pending], ["closed", 0]);
});

test("a server that never negotiates is sent no NOP", async () => {
  const { upstream, settle, pass } = await quietSession();
  upstream.deliver(bytes("Welcome\r\n> "));
  await settle();
  equal(await pass(3 * keepaliveMilliseconds), []);
});

test("NOPs do not pile up while the server is not reading", async () => {
  const { upstream, session, settle, pass } = await quietSession();
  upstream.deliver(new Uint8Array([255, 252, 99]));
  await settle();
  upstream.pause();
  session.send("look");
  await pass(5 * keepaliveMilliseconds);
  upstream.resume();
  await settle();
  equal(upstream.sent.splice(0), ["look\r\n"]);
  equal(await pass(), [nop]);
});

test("a failed attempt is recorded without an open event", async () => {
  const server = await FixtureServer.listen();
  await server.close();
  const harness = new Harness();
  harness.session.connect("127.0.0.1", server.port);
  await harness.closed();
  equal(summarize(harness.events()), [["connection", "connect-failed"]]);
});

test("commands are limited in length and to one line", async () => {
  const { harness, server, connection } = await connected();
  const longest = "y".repeat(maximumCommandBytes - 2);
  for (const line of [`${longest}y`, "a\nb"]) {
    let name = "";
    try {
      harness.session.send(line);
    } catch (error) {
      name = (error as Error).name;
    }
    equal(name, "RangeError");
  }
  equal(harness.session.send(longest).accepted, true);
  equal((await connection.receive(maximumCommandBytes)).length, 4_096);
  equal(
    summarize(harness.events()).length,
    2,
    "refused commands leave no event",
  );
  await connection.close();
  await harness.closed();
  await server.close();
});

test("another description can be set before connecting", async () => {
  const description = { ...defaultDescription, columns: 80, rows: 50 };
  const { harness, server, connection } = await connected(
    new Harness(dialTcp, description),
  );
  await connection.send(new Uint8Array([255, 253, 31]));
  equal(
    [...(await connection.receive(9))],
    [255, 250, 31, 0, 80, 0, 50, 255, 240],
  );
  await connection.close();
  await harness.closed();
  await server.close();
});

test("under follow, the size lent by the client in control reaches the game", async () => {
  const policy = { follow: true, columns: 90, rows: 20 };
  const { harness, server, connection } = await connected(
    new Harness(dialTcp, defaultDescription, policy),
  );
  const { session } = harness;
  await connection.send(new Uint8Array([255, 253, 31]));
  equal(
    [...(await connection.receive(9))],
    [255, 250, 31, 0, 90, 0, 20, 255, 240],
  );
  const holder = { lost: () => undefined };
  const watcher = { lost: () => undefined };
  session.control.acquire(holder, false);
  equal(session.window.lend(holder, { columns: 120, rows: 30 }), true);
  equal(session.window.lend(watcher, { columns: 50, rows: 15 }), false);
  equal(
    [...(await connection.receive(9))],
    [255, 250, 31, 0, 120, 0, 30, 255, 240],
  );
  // Taking control applies the new holder's size at once.
  session.control.acquire(watcher, true);
  equal(
    [...(await connection.receive(9))],
    [255, 250, 31, 0, 50, 0, 15, 255, 240],
  );
  await harness.until(
    () => harness.events().filter((it) => it.kind === "window").length === 3,
    "three sizes",
  );
  equal(
    summarize(harness.events()).filter(([kind]) => kind === "window"),
    [
      ["window", "90x20"],
      ["window", "120x30 lent"],
      ["window", "50x15 lent"],
    ],
  );
  await connection.close();
  await harness.closed();
  session.window.close();
  await server.close();
});

test("a game that chose US-ASCII gets nothing else", async () => {
  const { harness, server, connection } = await connected();
  const { session } = harness;
  const request = (name: string) =>
    Uint8Array.from(wire(255, 251, 42, 255, 250, 42, 1, ";", name, 255, 240));
  const refuses = () => {
    try {
      session.send("café");
      return false;
    } catch (error) {
      return error instanceof RangeError;
    }
  };
  const chosen = (count: number) =>
    harness.until(
      () =>
        harness.events().filter(({ kind }) => kind === "charset").length ===
        count,
      "the choice",
    );
  await connection.send(request("US-ASCII"));
  await chosen(1);
  equal(refuses(), true);
  equal(
    summarize(harness.events()).slice(1),
    [
      ["option", "remote 42 on"],
      ["charset", "US-ASCII"],
    ],
    "a refused command leaves no event",
  );
  equal(session.send("cafe").accepted, true);

  // The game can change its mind, and a new connection starts afresh.
  await connection.send(request("UTF-8"));
  await chosen(2);
  equal(refuses(), false);
  await connection.send(request("US-ASCII"));
  await chosen(3);
  equal(refuses(), true);
  await connection.close();
  await harness.closed();
  session.connect("127.0.0.1", server.port);
  const second = await accept(server);
  await harness.until(() => session.state.name === "connected", "connected");
  equal(refuses(), false);
  equal(text(await second.receive(7)), "café\r\n");
  await second.close();
  await harness.closed();
  await server.close();
});

test("the kernel's own slices can cut an option anywhere", async () => {
  // A long read is processed in slices of 4 KiB, and can pause between them.
  const slice = 4 * 1024;
  const record = async (before: number) => {
    const scripted = scriptedDial();
    const harness = new Harness(scripted.dial);
    harness.session.connect("fixture", 1);
    await settle();
    const padding = bytes(`${"x".repeat(before - 2)}\r\n`);
    scripted.deliver(Uint8Array.from([...padding, ...everyOption]));
    await settle();
    scripted.finish();
    await harness.closed();
    return {
      events: summarize(harness.events(2)),
      sent: scripted.sent.join(""),
    };
  };
  const wanted = await record(2);
  equal(wanted.events.length > 15, true);
  for (let at = 1; at < everyOption.length; at++)
    equal(await record(slice - at), wanted, `cut at ${at}`);
});

test("a GMCP message neither ends nor divides a line", async () => {
  const { harness, server, connection } = await connected();
  await connection.send(new Uint8Array([255, 251, 201]));
  await connection.send(bytes("You wal"));
  await connection.send(
    Uint8Array.from(
      wire(255, 250, 201, "Room.Info {}", 255, 240, "k north.\r\n"),
    ),
  );
  await harness.line("You walk north.");
  equal(summarize(harness.events(1)), [
    ["option", "remote 201 on"],
    ["gmcp", "sent", "Core.Hello"],
    ["gmcp", "sent", "Core.Supports.Set"],
    ["gmcp", "received", "Room.Info"],
    ["line", "newline", "You walk north."],
  ]);
  // The test must read what it was sent, or closing would look like an error.
  await connection.receive(introduction.length);
  await connection.close();
  await harness.closed();
  await server.close();
});

test("GMCP is sent under the rules for commands", async () => {
  const { harness, server, connection } = await connected();
  const { session } = harness;
  equal(session.sendGmcp("Core.Ping"), { accepted: false, reason: "gmcp-off" });
  const frame = (text: string) => wire(255, 250, 201, text, 255, 240);
  await connection.send(new Uint8Array([255, 251, 201]));
  equal([...(await connection.receive(introduction.length))], introduction);

  // One without data, one with, and one whose data is hidden by ECHO.
  session.sendGmcp("Core.Ping");
  const supports = '["Room 1"]';
  session.sendGmcp("Core.Supports.Set", supports);
  await connection.send(new Uint8Array([255, 251, 1]));
  await harness.until(() => session.serverEchoes, "ECHO");
  session.sendGmcp("Char.Login", '{"password":"synthetic-é"}');
  session.sendGmcp("Core.Ping");
  const wanted = [
    ...frame("Core.Ping"),
    ...frame(`Core.Supports.Set ${supports}`),
    255,
    253,
    1,
    ...frame('Char.Login {"password":"synthetic-é"}'),
    ...frame("Core.Ping"),
  ];
  equal([...(await connection.receive(wanted.length))], wanted);
  const sent = harness.events().filter(({ kind }) => kind === "gmcp");
  equal(
    sent.map(
      (event) =>
        event.kind === "gmcp" && [event.package, event.data, event.omitted],
    ),
    [
      ["Core.Hello", helloData, undefined],
      ["Core.Supports.Set", supportsData, undefined],
      ["Core.Ping", undefined, undefined],
      ["Core.Supports.Set", supports, undefined],
      ["Char.Login", undefined, "echo"],
      ["Core.Ping", undefined, undefined],
    ],
  );

  const before = harness.events().length;
  for (const [name, data] of [
    ["", undefined],
    ["Two Words", undefined],
    ["A\n", undefined],
    ["Long", "y".repeat(maximumCommandBytes - 9)],
  ] as const) {
    let error = "";
    try {
      session.sendGmcp(name, data);
    } catch (caught) {
      error = (caught as Error).name;
    }
    equal(error, "RangeError", name);
  }
  equal(harness.events().length, before, "refused messages leave no event");
  equal(
    session.sendGmcp("Long", "y".repeat(maximumCommandBytes - 10)).accepted,
    true,
  );
  await connection.receive(maximumCommandBytes);
  await connection.close();
  await harness.closed();
  equal(session.sendGmcp("Core.Ping"), {
    accepted: false,
    reason: "not-connected",
  });
  await server.close();
});

test("the memory that GMCP takes is counted", () => {
  const event = (data?: string): SessionEvent => ({
    v: 1,
    session: "run-1",
    seq: 1,
    time: "",
    generation: 1,
    kind: "gmcp",
    direction: "received",
    package: "Room.Info",
    ...(data !== undefined && { data }),
  });
  equal(eventCost(event("x".repeat(1_000))) - eventCost(event()), 2_000);
});

test("the data of an activity's end counts toward its memory cost", () => {
  const event = (data: string): SessionEvent => ({
    ...{ v: 1, session: "s", seq: 1, time: "", generation: 1 },
    ...{ client: { number: 1 }, kind: "activity-ended", activity: 1 },
    ...{ title: "", outcome: "done", data },
  });
  equal(eventCost(event("x".repeat(1_000))) - eventCost(event("")), 2_000);
});

await runSuite();
