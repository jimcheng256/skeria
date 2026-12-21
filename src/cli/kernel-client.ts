import {
  parseObject,
  serviceVersion,
  type ErrorCode,
  type Message,
} from "../service/messages.ts";
import { hasCode } from "../runtime/errors.ts";
import { readPieces, splitLines } from "../split-lines.ts";

/** The kernel refused a request. */
export class KernelError extends Error {
  override name = "KernelError";
  readonly code: ErrorCode;

  constructor({ code, message }: { code: ErrorCode; message: string }) {
    super(message);
    this.code = code;
  }
}

/** A connection to a running kernel. */
export class KernelClient {
  readonly #socket: PipeSocket;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #messages: AsyncGenerator<Message>;

  private constructor(socket: PipeSocket, streams: PipeSocketOpenInfo) {
    this.#socket = socket;
    this.#writer = streams.writable.getWriter();
    this.#messages = readMessages(streams.readable);
  }

  /** Returns undefined if no kernel is listening there. */
  static async connect(path: string): Promise<KernelClient | undefined> {
    const socket = new PipeSocket(path);
    socket.closed.catch(() => undefined);
    try {
      return new KernelClient(socket, await socket.opened);
    } catch (error) {
      if (hasCode(error, "ENOENT", "ECONNREFUSED")) return undefined;
      throw error;
    }
  }

  /** The ID of a request is its `op`, unless the fields give another. */
  async request(op: string, fields: object = {}): Promise<void> {
    const request = { v: serviceVersion, id: op, op, ...fields };
    const text = `${JSON.stringify(request)}\n`;
    await this.#writer.write(new TextEncoder().encode(text));
  }

  /**
   * Name this connection before subscribing or taking control. Returns its
   * client number.
   */
  async identify(name: string): Promise<number> {
    await this.request("identify", { name });
    return (await this.expect("identified")).client;
  }

  /** The next message, or undefined when the kernel has disconnected. */
  async receive(): Promise<Message | undefined> {
    const result = await this.#messages.next();
    return result.done ? undefined : result.value;
  }

  /** The same, but throws if it is an error. */
  async next(): Promise<Message | undefined> {
    const message = await this.receive();
    if (message?.type === "error") throw new KernelError(message);
    return message;
  }

  /** Skip to the next message of one type. */
  async expect<Type extends Message["type"]>(
    type: Type,
  ): Promise<Extract<Message, { type: Type }>> {
    for (;;) {
      const message = await this.next();
      if (message === undefined) throw new Error("the kernel disconnected");
      if (message.type === type)
        return message as Extract<Message, { type: Type }>;
    }
  }

  close(): void {
    this.#socket.close();
  }
}

async function* readMessages(
  readable: ReadableStream<Uint8Array>,
): AsyncGenerator<Message> {
  for await (const { bytes, whole } of splitLines(readPieces(readable))) {
    const message = whole ? parseObject(bytes) : undefined;
    if (message?.["v"] !== serviceVersion)
      throw new Error("the kernel sent something this version cannot read");
    yield message as unknown as Message;
  }
}
