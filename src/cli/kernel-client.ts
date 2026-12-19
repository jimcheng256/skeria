import {
  parseObject,
  serviceVersion,
  type Message,
} from "../service/messages.ts";
import { hasCode } from "../runtime/errors.ts";
import { readPieces, splitLines } from "../split-lines.ts";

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

  async request(op: string, fields: object = {}): Promise<void> {
    const request = { v: serviceVersion, id: op, op, ...fields };
    const text = `${JSON.stringify(request)}\n`;
    await this.#writer.write(new TextEncoder().encode(text));
  }

  /** The next message, or undefined when the kernel has disconnected. */
  async next(): Promise<Message | undefined> {
    const result = await this.#messages.next();
    if (result.done) return undefined;
    if (result.value.type === "error") throw new Error(result.value.message);
    return result.value;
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
