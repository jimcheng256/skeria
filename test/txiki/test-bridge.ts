import { runBridge } from "../../src/bridge/bridge.ts";
import {
  BridgedConnection,
  type KernelLink,
  type TelnetConnection,
} from "../../src/bridge/connection.ts";
import { BridgeOutput, originalOf } from "../../src/bridge/output.ts";
import { readableKinds } from "../../src/cli/render.ts";
import type { Message } from "../../src/service/messages.ts";
import type { SessionEvent } from "../../src/session/event.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const IAC = 255;
const [WILL, WONT, DO, SB, SE, GA, EOR] = [251, 252, 253, 250, 240, 249, 239];
const [ECHO, EOR_OPTION, NAWS] = [1, 25, 31];
const session = "01985f00-0000-7000-8000-000000000002";

/** Bytes as a string of one character each, so that they are easy to search. */
const binary = (...parts: (string | number[])[]) =>
  parts
    .map((part) =>
      typeof part === "string"
        ? String.fromCharCode(...new TextEncoder().encode(part))
        : String.fromCharCode(...part),
    )
    .join("");

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function until(isTrue: () => boolean, what: string): Promise<void> {
  await within(
    (async () => {
      while (!isTrue()) await sleep(2);
    })(),
    what,
  );
}

let seq = 0;
function event(body: Record<string, unknown>, replay = false): Message {
  const full = {
    v: 1,
    session,
    seq: ++seq,
    time: "2026-12-21T00:00:00.000Z",
    generation: 1,
    ...body,
  } as unknown as SessionEvent;
  return { type: "event", replay, event: full } as unknown as Message;
}

const acquired = (grant: number) =>
  ({
    v: 1,
    type: "acquired",
    id: "acquire",
    grant,
    generation: 1,
    client: 7,
  }) as unknown as Message;

const line = (text: string, ending = "newline", more = {}) =>
  event({ kind: "line", text, ending, ...more });

test("a line is rebuilt as the game sent it, without broken sequences", () => {
  equal(
    originalOf({
      text: "red and plain",
      controls: [
        { at: 0, sequence: "\u001b[31m", meaning: "style" },
        { at: 3, sequence: "\u001b[0m", meaning: "style" },
        { at: 3, sequence: "\u001b[?25l", meaning: "unknown" },
        { at: 13, sequence: "\u001b[3", meaning: "broken" },
      ],
    }),
    "\u001b[31mred\u001b[0m\u001b[?25l and plain",
  );
  equal(originalOf({ text: "plain" }), "plain");
});

function output() {
  const log: string[] = [];
  const out = new BridgeOutput({
    write: (text) => log.push(text),
    newline: () => log.push("CRLF"),
    prompt: () => log.push("GA"),
  });
  return { out, taken: () => log.splice(0) };
}

const lineEvent = (text: string, ending: string) =>
  ({ text, ending }) as unknown as Extract<SessionEvent, { kind: "line" }>;

test("a growing line is sent once, and ended as the game ended it", () => {
  const { out, taken } = output();
  out.tail({ text: "Na" });
  out.tail({ text: "Name: " });
  out.line(lineEvent("Name: ", "ga"));
  equal(taken(), ["Na", "me: ", "GA"]);
  out.line(lineEvent("You see", "limit"));
  out.line(lineEvent(" a cat.", "newline"));
  out.line(lineEvent("", "newline"));
  out.line(lineEvent("> ", "committed"));
  out.line(lineEvent("Bye.", "closed"));
  equal(taken(), [
    "You see",
    " a cat.",
    "CRLF",
    "CRLF",
    "> ",
    "GA",
    "Bye.",
    "CRLF",
  ]);
});

test("a notice is on a line of its own", () => {
  const { out, taken } = output();
  out.notice("-- first");
  out.tail({ text: "Password: " });
  out.notice("-- in the middle");
  // The rest of the line is sent whole again, on a line of its own.
  out.line(lineEvent("Password: ", "eor"));
  equal(taken(), [
    "-- first",
    "CRLF",
    "Password: ",
    "CRLF",
    "-- in the middle",
    "CRLF",
    "Password: ",
    "GA",
  ]);
});

test("the client's Enter ends an unfinished line", () => {
  const { out, taken } = output();
  out.tail({ text: "Name: " });
  out.entered();
  out.line(lineEvent("Name: ", "newline"));
  out.line(lineEvent("Hello.", "newline"));
  equal(taken(), ["Name: ", "Hello.", "CRLF"]);
  out.tail({ text: "What? " });
  out.entered();
  out.line(lineEvent("What? Speak up.", "newline"));
  equal(taken(), ["What? ", "Speak up.", "CRLF"], "more text is sent");
});

test("a line that is not what was shown of it starts again", () => {
  const { out, taken } = output();
  out.tail({ text: "abc" });
  out.tail({ text: "xyz" });
  equal(taken(), ["abc", "CRLF", "xyz"]);
});

/** A kernel that says what the test tells it to, and records requests. */
class ScriptedKernel implements KernelLink {
  readonly requests: Record<string, unknown>[] = [];
  readonly #number: number;
  readonly #queue: (Message | undefined)[] = [];
  #wake = Promise.withResolvers<undefined>();
  closed = false;

  /** The number that identifying gives. */
  constructor(number = 7) {
    this.#number = number;
  }

  say(...messages: Message[]): void {
    this.#queue.push(...messages);
    this.#wake.resolve(undefined);
  }

  hangUp(): void {
    this.#queue.push(undefined);
    this.#wake.resolve(undefined);
  }

  async request(op: string, fields: object = {}): Promise<void> {
    this.requests.push({ op, ...fields });
    await Promise.resolve();
  }

  async identify(name: string): Promise<number> {
    await this.request("identify", { name });
    return this.#number;
  }

  async receive(): Promise<Message | undefined> {
    while (this.#queue.length === 0) {
      await this.#wake.promise;
      this.#wake = Promise.withResolvers<undefined>();
    }
    return this.#queue.shift();
  }

  async expect<Type extends Message["type"]>(
    type: Type,
  ): Promise<Extract<Message, { type: Type }>> {
    for (;;) {
      const message = await this.receive();
      if (message === undefined) throw new Error("the kernel disconnected");
      if (message.type === "error") throw new Error(message.message);
      if (message.type === type)
        return message as Extract<Message, { type: Type }>;
    }
  }

  close(): void {
    this.closed = true;
    this.hangUp();
  }

  ops(): string[] {
    return this.requests.map(({ op }) => String(op));
  }

  last(op: string): Record<string, unknown> | undefined {
    return this.requests.findLast((request) => request["op"] === op);
  }
}

const hello = () =>
  ({ v: 1, type: "hello", session, name: "demo", latest: 0 }) as Message;

function status(more: Record<string, unknown> = {}): Message {
  return {
    v: 1,
    type: "status",
    id: "status",
    status: {
      connection: { name: "connected" },
      serverEchoes: false,
      connected: [],
      ...more,
    },
  } as unknown as Message;
}

/** A MUD client on the other end of in-memory streams. */
function mudClient() {
  const toBridge = new TransformStream<Uint8Array, Uint8Array>();
  const fromBridge = new TransformStream<Uint8Array, Uint8Array>();
  const writer = toBridge.writable.getWriter();
  let received = "";
  let closed = false;
  void (async () => {
    const reader = fromBridge.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({
        value: undefined,
        done: true,
      }));
      if (done || value === undefined) return;
      received += String.fromCharCode(...value);
    }
  })();
  const telnet: TelnetConnection = {
    readable: toBridge.readable,
    writable: fromBridge.writable,
    peer: { address: "127.0.0.1", port: 52344 },
    close: () => {
      closed = true;
      writer.close().catch(() => undefined);
    },
  };
  return {
    telnet,
    type: (...parts: (string | number[])[]) =>
      writer.write(Uint8Array.from(binary(...parts), (c) => c.charCodeAt(0))),
    leave: () => writer.close(),
    received: () => received,
    shows: (...parts: (string | number[])[]) =>
      until(
        () => received.includes(binary(...parts)),
        `${JSON.stringify(binary(...parts))} in ${JSON.stringify(received)}`,
      ),
    isClosed: () => closed,
  };
}

function bridged(options: { takeover?: boolean; number?: number } = {}) {
  const kernel = new ScriptedKernel(options.number);
  const client = mudClient();
  const connection = new BridgedConnection({
    telnet: client.telnet,
    kernel,
    takeover: options.takeover ?? false,
    last: 20,
  });
  kernel.say(hello());
  return { kernel, client, connection };
}

test("a client names itself, subscribes and asks for control", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  equal(kernel.requests.slice(0, 4), [
    { op: "identify", name: "telnet 127.0.0.1:52344" },
    { op: "status" },
    {
      op: "subscribe",
      last: 20,
      kinds: readableKinds,
    },
    { op: "acquire", takeover: false },
  ]);
  await client.shows([IAC, WILL, EOR_OPTION, IAC, DO, NAWS]);
  kernel.say(acquired(3));
  kernel.say(line("Welcome.", "newline", {}), {
    v: 1,
    type: "bye",
  } as Message);
  equal(await within(running, "the end"), "bye");
  await client.shows("Welcome.\r\n-- the session has ended\r\n");
  equal(client.isClosed(), true);
  equal(kernel.closed, true);
});

test("client messages appear as separate Telnet notices", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  kernel.say(
    event({
      kind: "message",
      client: { number: 2, name: "mapper" },
      to: 7,
      topic: "map",
      text: "Ready.",
    }),
  );
  await client.shows("-- mapper (#2) [map]: Ready.\r\n");
  await client.leave();
  equal(await within(running, "the end"), "left");
});

test("typed lines are sent, and only others' commands are shown", async () => {
  const { kernel, client, connection } = bridged({ takeover: true });
  kernel.say(status());
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  equal(kernel.last("acquire"), { op: "acquire", takeover: true });
  kernel.say(acquired(3));
  await client.type("look\r\n", "say ", [0xc3, 0xa9], "\r\n");
  await until(
    () => kernel.ops().filter((op) => op === "send").length === 2,
    "sends",
  );
  const sends = kernel.requests.filter(({ op }) => op === "send");
  equal(
    sends.map(({ grant, text }) => [grant, text]),
    [
      [3, "look"],
      [3, "say é"],
    ],
  );
  const [first] = sends;
  kernel.say(
    event({ kind: "input", text: "look", grant: 3, request: first?.["id"] }),
    event({ kind: "input", text: "north", grant: 4, request: "other-1" }),
  );
  await client.shows("> north\r\n");
  equal(client.received().includes("> look"), false, "its own is not shown");
  await client.type("x".repeat(5000), "\r\n");
  await client.shows("-- not sent: a command is limited to 4094 bytes\r\n");
  await client.leave();
  equal(await within(running, "the end"), "left");
  equal(kernel.closed, true);
});

test("a client without control is told who has it", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(
    status({
      connected: [
        { number: 2, name: "ske play", controlling: true },
        { number: 7, controlling: false },
      ],
    }),
  );
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  kernel.say({
    v: 1,
    type: "error",
    id: "acquire",
    code: "control-held",
    message: "another client has control",
  } as Message);
  await client.shows("-- only watching: ske play has control\r\n");
  await client.type("north\r\n");
  await client.shows("-- not sent: ske play has control\r\n");
  // Another client takes control from the one that had it.
  kernel.say(
    event({
      kind: "control",
      state: "acquired",
      grant: 5,
      client: { number: 9 },
    }),
  );
  await client.type("south\r\n");
  await client.shows("-- not sent: client 9 has control\r\n");
  equal(kernel.ops().includes("send"), false);
  void client.leave();
  await within(running, "the end");
});

test("a client that loses control is told who took it", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  kernel.say(acquired(3), {
    v: 1,
    type: "revoked",
    grant: 3,
    reason: "takeover",
    by: { number: 2, name: "ske play" },
  } as Message);
  await client.shows("-- ske play took control\r\n");
  await client.type("north\r\n");
  await client.shows("-- not sent: ske play has control\r\n");
  void client.leave();
  await within(running, "the end");
});

test("input is hidden while the game hides it", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status({ serverEchoes: true }));
  const running = connection.run();
  await client.shows([IAC, WILL, ECHO]);
  await client.type([IAC, DO, ECHO]);
  kernel.say(
    event({ kind: "option", side: "remote", option: ECHO, enabled: false }),
  );
  await client.shows([IAC, WONT, ECHO]);
  void client.leave();
  await within(running, "the end");
});

test("the client's window size is lent", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await client.type([IAC, WILL, NAWS, IAC, SB, NAWS, 0, 120, 0, 40, IAC, SE]);
  await until(() => kernel.ops().includes("resize"), "resize");
  equal(kernel.last("resize"), { op: "resize", columns: 120, rows: 40 });
  // Refusing a size changes nothing for the client.
  kernel.say({
    v: 1,
    type: "error",
    id: "resize",
    code: "bad-request",
    message: "no",
  } as Message);
  kernel.say(line("still here"));
  await client.shows("still here\r\n");
  void client.leave();
  await within(running, "the end");
});

test("prompts are marked with EOR for a client that agrees", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await client.shows([IAC, WILL, EOR_OPTION]);
  kernel.say(line("> ", "ga"));
  await client.shows("> ", [IAC, GA]);
  await client.type([IAC, DO, EOR_OPTION]);
  // The answer is read before the next line, as the client sends it first.
  await sleep(20);
  kernel.say(line(">> ", "eor"));
  await client.shows(">> ", [IAC, EOR]);
  void client.leave();
  await within(running, "the end");
});

test("replayed history is followed by a notice, and nothing else is", async () => {
  const replayed = bridged();
  replayed.kernel.say(status());
  const first = replayed.connection.run();
  replayed.kernel.say(
    event({ kind: "line", text: "Long ago.", ending: "newline" }, true),
    { v: 1, type: "live" } as Message,
  );
  await replayed.client.shows(
    "Long ago.\r\n-- the lines above came before you connected\r\n",
  );
  void replayed.client.leave();
  await within(first, "the end");

  const fresh = bridged();
  fresh.kernel.say(status());
  const second = fresh.connection.run();
  fresh.kernel.say({ v: 1, type: "live" } as Message, line("Now."));
  await fresh.client.shows("Now.\r\n");
  equal(fresh.client.received().includes("before you connected"), false);
  void fresh.client.leave();
  await within(second, "the end");
});

test("a kernel that goes without goodbye ends the client", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  kernel.hangUp();
  equal(await within(running, "the end"), "lost");
  await client.shows("-- the bridge lost the session\r\n");
  equal(client.isClosed(), true);
});

test("stopping a connection tells the client", async () => {
  const { kernel, client, connection } = bridged();
  kernel.say(status());
  const running = connection.run();
  await until(() => kernel.ops().includes("acquire"), "acquire");
  connection.stop("-- the bridge has stopped");
  equal(await within(running, "the end"), "stopped");
  await client.shows("-- the bridge has stopped\r\n");
  equal(client.isClosed(), true);
});

/** Kernels for runBridge: the first is its watcher. */
function kernels() {
  const made: ScriptedKernel[] = [];
  const connect = () => {
    const kernel = new ScriptedKernel(made.length + 1);
    kernel.say(hello());
    if (made.length > 0) kernel.say(status());
    made.push(kernel);
    return Promise.resolve(kernel);
  };
  return { made, connect };
}

async function telnetTo(port: number) {
  const socket = await tjs.connect("tcp", "127.0.0.1", port);
  const { readable, writable } = await socket.opened;
  let received = "";
  void (async () => {
    const reader = readable.getReader();
    for (;;) {
      const { value, done } = await reader
        .read()
        .catch(() => ({ value: undefined, done: true }));
      if (done || value === undefined) {
        received += "<closed>";
        return;
      }
      received += String.fromCharCode(...value);
    }
  })();
  return {
    socket,
    writer: writable.getWriter(),
    shows: (text: string) =>
      until(() => received.includes(text), `${text} in ${received}`),
  };
}

test("the bridge serves clients until it is stopped", async () => {
  const { made, connect } = kernels();
  const stopping = new AbortController();
  const listening = Promise.withResolvers<number>();
  const running = runBridge({
    name: "demo",
    port: 0,
    connect,
    takeover: false,
    last: 20,
    listening: (_address, port) => {
      listening.resolve(port);
      return Promise.resolve();
    },
    signal: stopping.signal,
  });
  const port = await within(listening.promise, "listening");
  const first = await telnetTo(port);
  await until(() => made.length === 2, "a kernel for the client");
  const own = made[1];
  await until(() => own?.ops().includes("identify") === true, "identify");
  const name = own?.requests[0]?.["name"];
  equal(typeof name === "string" && name.startsWith("telnet 127.0.0.1:"), true);
  own?.say(line("Hello, client."));
  await first.shows("Hello, client.\r\n");
  stopping.abort();
  equal(await within(running, "stopping"), "stopped");
  await first.shows("-- the bridge has stopped\r\n");
  await first.shows("<closed>");
  equal(
    made.every((kernel) => kernel.closed),
    true,
    "every kernel connection is closed",
  );
  first.socket.close();
});

test("the bridge ends with the session", async () => {
  const { made, connect } = kernels();
  const listening = Promise.withResolvers<number>();
  const running = runBridge({
    name: "demo",
    port: 0,
    connect,
    takeover: false,
    last: 20,
    listening: (_address, port) => {
      listening.resolve(port);
      return Promise.resolve();
    },
    signal: new AbortController().signal,
  });
  const port = await within(listening.promise, "listening");
  const client = await telnetTo(port);
  await until(() => made.length === 2, "a kernel for the client");
  for (const kernel of made) kernel.say({ v: 1, type: "bye" } as Message);
  equal(await within(running, "the end"), "session-ended");
  await client.shows("-- the session has ended\r\n");
  await client.shows("<closed>");
  client.socket.close();
});

test("a port in use is explained", async () => {
  const other = await tjs.listen("tcp", "127.0.0.1", 0);
  const { localPort } = await other.opened;
  const { connect } = kernels();
  let message = "";
  try {
    await runBridge({
      name: "demo",
      port: localPort,
      connect,
      takeover: false,
      last: 20,
      listening: () => Promise.resolve(),
      signal: new AbortController().signal,
    });
  } catch (error) {
    message = (error as Error).message;
  }
  equal(message, `port ${localPort} is in use by another program`);
  other.close();
});

await runSuite();
