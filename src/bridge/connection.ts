import { CommandQueue } from "../cli/command-queue.ts";
import { hidesInput } from "../cli/hidden-input.ts";
import type { KernelClient } from "../cli/kernel-client.ts";
import { readableKinds, Renderer, takeoverNotice } from "../cli/render.ts";
import { withDeadline } from "../runtime/deadline.ts";
import type { Message } from "../service/messages.ts";
import type { ClientOrigin } from "../session/event.ts";
import { readPieces } from "../split-lines.ts";
import { BridgeOutput } from "./output.ts";
import { TelnetPeer } from "./telnet-peer.ts";
import { maximumTypedBytes, type Typed } from "./typed-lines.ts";

/** The parts of a kernel client that the bridge uses. */
export type KernelLink = Pick<
  KernelClient,
  "request" | "receive" | "expect" | "identify" | "close"
>;

/** A MUD client's connection to the bridge. */
export interface TelnetConnection {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly peer?: { readonly address: string; readonly port: number };
  /** Drop the connection, releasing blocked reads and writes. */
  close(): void;
}

export interface ConnectionOptions {
  readonly telnet: TelnetConnection;
  /** A connection of its own to the kernel, whose hello is not read yet. */
  readonly kernel: KernelLink;
  /** Take control from another client on connecting. */
  readonly takeover: boolean;
  /** How many events back to begin. */
  readonly last: number;
}

/** How long a client has to take the last of its output. */
const flushMilliseconds = 1_000;

/** How the connection ended. */
export type Ending = "bye" | "left" | "lost" | "stopped";

/** The name a Telnet client has in the session. */
export const clientName = (peer: TelnetConnection["peer"]): string =>
  peer === undefined ? "telnet" : `telnet ${peer.address}:${peer.port}`;

const describeHolder = (holder: ClientOrigin): string =>
  holder.name ?? `client ${holder.number}`;

/**
 * One MUD client, bridged to the session through a kernel connection of its
 * own. It reads from the kernel only as fast as the client takes what it is
 * sent, so a slow client delays nobody else.
 */
export class BridgedConnection {
  readonly #options: ConnectionOptions;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #peer: TelnetPeer;
  readonly #output: BridgeOutput;
  /** Only for notices, which it words as the other clients do. */
  readonly #notices = new Renderer({ unfinished: false, color: false });
  readonly #commands: CommandQueue;
  readonly #ended = Promise.withResolvers<Ending>();
  #written: Promise<void> = Promise.resolve();
  #isGone = false;
  #number = 0;
  /** Who has control, if anyone, as far as this connection knows. */
  #holder: ClientOrigin | undefined;
  #replayed = 0;

  constructor(options: ConnectionOptions) {
    this.#options = options;
    this.#writer = options.telnet.writable.getWriter();
    this.#writer.closed.catch(() => undefined);
    this.#peer = new TelnetPeer({
      send: (bytes) => {
        this.#send(bytes);
      },
      typed: (typed) => {
        this.#typed(typed);
      },
      sized: (columns, rows) => {
        this.#request("resize", { columns, rows });
      },
      diagnostic: () => undefined,
    });
    this.#output = new BridgeOutput(this.#peer);
    this.#commands = new CommandQueue({
      request: (op, fields) => options.kernel.request(op, fields),
      refused: (_command, reason) => {
        this.notice(`-- not sent: ${this.#refusal(reason)}`);
      },
      idle: () => undefined,
      failed: (error) => {
        this.#ended.reject(error);
      },
    });
  }

  /** Runs until the session ends, either side leaves, or `stop` is called. */
  async run(): Promise<Ending> {
    this.#ended.promise.catch(() => undefined);
    try {
      this.#peer.start();
      await this.#begin();
      void this.#listen().then(
        (ending) => {
          this.#ended.resolve(ending);
        },
        (error: unknown) => {
          this.#ended.reject(error);
        },
      );
      void this.#read().then(() => {
        this.#ended.resolve("left");
      });
      return await this.#ended.promise;
    } catch (error) {
      if (!this.#isGone)
        this.notice(
          `-- the bridge failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      throw error;
    } finally {
      // A client that has stopped reading gets no more time than this.
      await withDeadline(this.#flush(), flushMilliseconds, "flushing").catch(
        () => undefined,
      );
      this.#close();
    }
  }

  /** End the connection with a notice. */
  stop(text: string): void {
    this.notice(text);
    this.#ended.resolve("stopped");
  }

  notice(text: string): void {
    this.#output.notice(text);
  }

  async #begin(): Promise<void> {
    const { kernel, telnet, takeover, last } = this.#options;
    const hello = await kernel.expect("hello");
    this.#number = hello.client;
    await kernel.identify(clientName(telnet.peer));
    await kernel.request("status");
    const { status } = await kernel.expect("status");
    this.#peer.hidesInput = status.serverEchoes;
    this.#holder = status.connected.find((client) => client.controlling);
    await kernel.request("subscribe", { last, kinds: readableKinds });
    if (status.connection.name === "connected")
      await this.#commands.acquire(takeover);
  }

  async #listen(): Promise<Ending> {
    for (;;) {
      const message = await this.#options.kernel.receive();
      if (message === undefined) {
        this.notice("-- the bridge lost the session");
        return "lost";
      }
      await this.#handle(message);
      // Take no more from the kernel until the client has what it was sent.
      await this.#flush();
      if (this.#isGone) return "left";
      if (message.type === "bye") return "bye";
    }
  }

  async #handle(message: Message): Promise<void> {
    switch (message.type) {
      case "acquired":
        this.#commands.acquired(message.grant);
        this.#holder = { number: this.#number };
        return;
      case "revoked":
        if (this.#commands.revoked(message.grant)) {
          this.#holder = message.by;
          if (message.reason === "takeover")
            this.notice(`-- ${takeoverNotice(message.by)}`);
        }
        return;
      case "settled":
        this.#commands.settled(message.id);
        return;
      case "error":
        await this.#refused(message);
        return;
      case "event":
        await this.#event(message);
        return;
      case "tail":
        this.#output.tail(message.tail);
        return;
      case "live":
        if (this.#replayed > 0)
          this.notice("-- the lines above came before you connected");
        return;
      default:
        this.#renderNotice(message);
    }
  }

  async #event({ event, replay }: Extract<Message, { type: "event" }>) {
    if (replay) this.#replayed++;
    const isHidden = hidesInput(event);
    if (isHidden !== undefined) this.#peer.hidesInput = isHidden;
    switch (event.kind) {
      case "line":
        this.#output.line(event);
        return;
      case "input":
        if (!this.#commands.isOwn(event.request)) break;
        return;
      case "control":
        if (!replay)
          this.#holder = event.state === "acquired" ? event.client : undefined;
        return;
      case "connection":
        // Control ended with the last connection, so nobody has it now.
        if (event.state === "open" && !replay)
          await this.#commands.acquire(false);
        break;
      default:
        break;
    }
    this.#renderNotice({ type: "event", event, replay });
  }

  async #refused(error: Extract<Message, { type: "error" }>): Promise<void> {
    if (error.id === "acquire") {
      if (error.code === "control-held" && this.#holder !== undefined)
        this.notice(
          `-- only watching: ${describeHolder(this.#holder)} has control`,
        );
      this.#commands.acquired();
      return;
    }
    // A size that could not be lent changes nothing that the client sees.
    if (error.id === "resize") return;
    if (!(await this.#commands.rejected(error))) throw new Error(error.message);
  }

  #refusal(reason: string): string {
    if (this.#commands.hasControl) return reason;
    const holder = this.#holder;
    return holder === undefined || holder.number === this.#number
      ? reason
      : `${describeHolder(holder)} has control`;
  }

  #renderNotice(message: Message): void {
    const text = this.#notices.render(message).replace(/\n$/, "");
    if (text !== "") this.notice(text);
  }

  #typed(typed: Typed): void {
    this.#output.entered();
    if (typed.kind === "too-long") {
      this.notice(
        `-- not sent: a command is limited to ${maximumTypedBytes} bytes`,
      );
      return;
    }
    this.#commands.add({ text: typed.text, isHidden: this.#peer.hidesInput });
  }

  async #read(): Promise<void> {
    try {
      for await (const piece of readPieces(this.#options.telnet.readable))
        this.#peer.receive(piece);
    } catch {
      // The client is gone either way.
    }
    this.#peer.end();
  }

  #request(op: string, fields: object): void {
    this.#options.kernel.request(op, fields).catch(() => undefined);
  }

  #send(bytes: Uint8Array): void {
    if (this.#isGone) return;
    this.#written = this.#written
      .then(() => this.#writer.write(bytes))
      .catch(() => {
        this.#isGone = true;
      });
  }

  #flush(): Promise<void> {
    return this.#written;
  }

  #close(): void {
    this.#isGone = true;
    this.#options.telnet.close();
    this.#options.kernel.close();
  }
}
