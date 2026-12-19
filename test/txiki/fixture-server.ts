import { within } from "./suite.ts";

/** A loopback server that a test drives one step at a time. */
export class FixtureServer {
  readonly port: number;
  readonly #listener: TCPServerSocket;
  readonly #incoming: ReadableStreamDefaultReader<TCPSocket>;

  private constructor(
    listener: TCPServerSocket,
    info: Awaited<TCPServerSocket["opened"]>,
  ) {
    this.#listener = listener;
    this.#incoming = info.readable.getReader();
    this.port = info.localPort;
  }

  static async listen(): Promise<FixtureServer> {
    const listener = await tjs.listen("tcp", "127.0.0.1", 0);
    return new FixtureServer(listener, await listener.opened);
  }

  async accept(): Promise<FixtureConnection> {
    const { value } = await within(this.#incoming.read(), "accept");
    if (value === undefined) throw new Error("the fixture server closed");
    return new FixtureConnection(value, await value.opened);
  }

  async close(): Promise<void> {
    this.#incoming.releaseLock();
    this.#listener.close();
    await this.#listener.closed;
  }
}

/**
 * The server side of one connection. It reads only when a test calls receive()
 * or drain(), so a test that calls neither is a server that stopped reading.
 */
export class FixtureConnection {
  readonly #socket: TCPSocket;
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  #unread: number[] = [];

  constructor(socket: TCPSocket, info: Awaited<TCPSocket["opened"]>) {
    this.#socket = socket;
    this.#reader = info.readable.getReader();
    this.#writer = info.writable.getWriter();
  }

  /** Two sends can arrive as one read unless the test waits between them. */
  async send(bytes: Uint8Array): Promise<void> {
    await within(this.#writer.write(bytes), "fixture send");
  }

  /** Read exactly this many bytes, leaving any others for the next call. */
  async receive(length: number): Promise<Uint8Array> {
    while (this.#unread.length < length) {
      const { value, done } = await within(this.#reader.read(), "receive");
      if (done) throw new Error(`ended after ${this.#unread.length} bytes`);
      this.#unread.push(...value);
    }
    return new Uint8Array(this.#unread.splice(0, length));
  }

  /** Read until the client finishes, and count the bytes. */
  async drain(): Promise<number> {
    let total = this.#unread.length;
    this.#unread = [];
    for (;;) {
      const { value, done } = await within(this.#reader.read(), "drain");
      if (done) return total;
      total += value.length;
    }
  }

  async close(): Promise<void> {
    this.#socket.close();
    await this.#socket.closed.catch(() => undefined);
  }
}
