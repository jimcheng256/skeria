/* A client for docs/client-protocol.md, written from that page alone. */
export interface Message {
  readonly type: string;
  readonly id?: string;
  readonly [field: string]: unknown;
}

export class RequestError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type Pipe = {
  readonly opened: Promise<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
};
const { connect } = (
  globalThis as unknown as {
    tjs: { connect(transport: "pipe", path: string): Promise<Pipe> };
  }
).tjs;

interface Waiting {
  readonly type: string;
  readonly done: (message: Message) => void;
  readonly fail: (error: Error) => void;
}

export class Client {
  readonly #lines: AsyncGenerator<string>;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #waiting = new Map<string, Waiting[]>();
  #hasEnded = false;

  private constructor(
    lines: AsyncGenerator<string>,
    writer: WritableStreamDefaultWriter<Uint8Array>,
  ) {
    this.#lines = lines;
    this.#writer = writer;
  }

  static async open(path: string): Promise<Client> {
    const socket = await connect("pipe", path);
    const { readable, writable } = await socket.opened;
    return new Client(readLines(readable), writable.getWriter());
  }

  /** Give every message to `handle`, in order, until the connection ends. */
  async follow(handle: (message: Message) => void): Promise<void> {
    try {
      for await (const line of this.#lines) {
        const message = JSON.parse(line) as Message;
        this.#answer(message);
        handle(message);
      }
    } finally {
      this.#hasEnded = true;
      for (const waiting of this.#waiting.values())
        for (const { fail } of waiting) fail(new Error("the session is gone"));
      this.#waiting.clear();
    }
  }

  /** Ask, and wait for an answer of each of these types, in this order. */
  ask(op: string, fields: object, ...types: string[]): Promise<Message>[] {
    const id = crypto.randomUUID();
    const answers = types.map(
      (type) =>
        new Promise<Message>((done, fail) => {
          const waiting = this.#waiting.get(id) ?? [];
          waiting.push({ type, done, fail });
          this.#waiting.set(id, waiting);
        }),
    );
    // Not every caller waits for all of them.
    for (const answer of answers) answer.catch(() => undefined);
    if (this.#hasEnded) this.#fail(id, new Error("the session is gone"));
    else {
      const line = `${JSON.stringify({ v: 1, id, op, ...fields })}\n`;
      this.#writer.write(new TextEncoder().encode(line)).catch((error) => {
        this.#fail(id, error as Error);
      });
    }
    return answers;
  }

  #fail(id: string, error: Error): void {
    for (const { fail } of this.#waiting.get(id) ?? []) fail(error);
    this.#waiting.delete(id);
  }

  #answer(message: Message): void {
    const { id } = message;
    if (id === undefined) return;
    const waiting = this.#waiting.get(id);
    if (message.type === "error")
      this.#fail(
        id,
        new RequestError(String(message["code"]), String(message["message"])),
      );
    else if (waiting?.[0]?.type === message.type) {
      waiting.shift()?.done(message);
      if (waiting.length === 0) this.#waiting.delete(id);
    }
  }
}

async function* readLines(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const parts = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = parts.pop() ?? "";
    yield* parts;
  }
}
