import type { Message } from "../service/messages.ts";
import {
  maximumCommandBacklog,
  maximumCommandBytes,
} from "../session/session.ts";
import { readPieces } from "../split-lines.ts";
import { ECHO } from "../telnet/options/echo.ts";
import type { KernelClient } from "./kernel-client.ts";
import type { Renderer } from "./render.ts";
import { Typing } from "./typing.ts";

/**
 * How many commands may be on their way. Few enough that even the longest ones
 * fit in the kernel's backlog.
 */
const maximumUnsettled = maximumCommandBacklog / maximumCommandBytes;

export interface PlayOptions {
  readonly client: KernelClient;
  readonly renderer: Renderer;
  readonly print: (text: string) => Promise<void>;
  readonly input: ReadableStream<Uint8Array>;
  /** Stop or start showing what is typed. Absent if it is not a terminal. */
  readonly setRaw: ((isRaw: boolean) => void) | undefined;
  /** Take control from another client. */
  readonly takeover: boolean;
  /** How many events back to begin. */
  readonly last: number;
}

/** A minimal interactive client: the output as it comes, and lines to send. */
export async function play(options: PlayOptions): Promise<void> {
  const player = new Player(options);
  try {
    await player.run();
  } finally {
    options.setRaw?.(false);
    options.client.close();
  }
}

class Player {
  readonly #options: PlayOptions;
  readonly #typing = new Typing();
  /** Starts every request ID, so that it is unique among all clients. */
  readonly #prefix = crypto.randomUUID();
  readonly #unsettled = new Set<string>();
  #count = 0;
  #grant: number | undefined;
  /** Lines that are typed but not sent yet. */
  readonly #waiting: string[] = [];
  #sending: Promise<void> | undefined;
  #isAcquiring = false;
  #hasLeft = false;
  readonly #done = Promise.withResolvers<undefined>();

  constructor(options: PlayOptions) {
    this.#options = options;
  }

  async run(): Promise<void> {
    const { client, last } = this.#options;
    const { latest } = await client.expect("hello");
    await client.request("status");
    const { status } = await client.expect("status");
    this.#hide(status.serverEchoes);
    await client.request("subscribe", { after: Math.max(0, latest - last) });
    if (status.connection.name === "connected")
      await this.#acquire(this.#options.takeover);
    const listening = this.#listen();
    this.#done.promise.catch(() => undefined);
    const typing = this.#type();
    typing.catch(() => undefined);
    // Output can go on for ever, so leaving ends it. Typing can, too.
    await Promise.race([listening, typing.then(() => this.#done.promise)]);
  }

  async #listen(): Promise<void> {
    for (;;) {
      const message = await this.#options.client.receive();
      if (message === undefined)
        throw new Error("the kernel disconnected without saying goodbye");
      await this.#handle(message);
      if (message.type === "bye") return;
    }
  }

  async #handle(message: Message): Promise<void> {
    switch (message.type) {
      case "acquired":
        this.#grant = message.grant;
        this.#answered();
        return;
      case "revoked":
        if (message.grant !== this.#grant) return;
        this.#grant = undefined;
        if (message.reason === "takeover")
          await this.#notice("-- another client took control");
        return;
      case "settled":
        this.#settle(message.id);
        return;
      case "error":
        await this.#refused(message);
        return;
      case "event":
        await this.#watch(message);
        break;
      default:
        break;
    }
    const isOwn =
      message.type === "event" &&
      message.event.kind === "input" &&
      message.event.request?.startsWith(this.#prefix) === true;
    if (!isOwn) await this.#print(this.#options.renderer.render(message));
  }

  async #watch({ event, replay }: Extract<Message, { type: "event" }>) {
    if (event.kind === "option" && event.option === ECHO) {
      if (event.side === "remote") this.#hide(event.enabled);
    } else if (event.kind === "connection") {
      this.#hide(false);
      // Control ended with the last connection, so nobody has it now.
      if (event.state === "open" && !replay) await this.#acquire(false);
    }
  }

  async #refused(error: Extract<Message, { type: "error" }>): Promise<void> {
    if (error.id === "acquire") {
      if (error.code === "control-held")
        await this.#notice(
          "-- only watching: another client has control. Use --take to take it",
        );
      this.#answered();
      return;
    }
    if (error.id === undefined || !this.#unsettled.has(error.id))
      throw new Error(error.message);
    await this.#notice(`-- not sent: ${error.message}`);
    this.#settle(error.id);
  }

  async #acquire(takeover: boolean): Promise<void> {
    this.#isAcquiring = true;
    await this.#options.client.request("acquire", { takeover });
  }

  /** Control was granted or refused, so typed lines need not wait. */
  #answered(): void {
    this.#isAcquiring = false;
    this.#sendWaiting();
  }

  /**
   * Every line goes through here, one at a time, so they leave in the order in
   * which they were typed.
   */
  #sendWaiting(): void {
    this.#sending ??= (async () => {
      while (!this.#isAcquiring && this.#unsettled.size < maximumUnsettled) {
        const line = this.#waiting.shift();
        if (line === undefined) break;
        await this.#send(line);
      }
    })()
      .catch((error: unknown) => {
        this.#done.reject(error);
      })
      .finally(() => {
        this.#sending = undefined;
        // Something may have changed just after the loop ended.
        if (
          this.#waiting.length > 0 &&
          !this.#isAcquiring &&
          this.#unsettled.size < maximumUnsettled
        )
          this.#sendWaiting();
        else this.#finishIfDone();
      });
  }

  async #type(): Promise<void> {
    for await (const bytes of readPieces(this.#options.input)) {
      const { lines, left } = this.#typing.push(bytes);
      for (const line of lines) await this.#enter(line);
      if (left) break;
    }
    const last = this.#typing.end();
    if (last !== undefined) await this.#enter(last);
    this.#hasLeft = true;
    this.#finishIfDone();
  }

  async #enter(line: string): Promise<void> {
    if (this.#options.setRaw !== undefined) {
      // The terminal shows no line break for a hidden line.
      if (this.#typing.isRaw) await this.#print("\n");
      this.#options.renderer.entered();
    }
    this.#waiting.push(line);
    this.#sendWaiting();
  }

  async #send(text: string): Promise<void> {
    if (this.#grant === undefined) {
      await this.#notice("-- not sent: you do not have control");
      return;
    }
    const id = `${this.#prefix}-${++this.#count}`;
    this.#unsettled.add(id);
    await this.#options.client.request("send", {
      id,
      grant: this.#grant,
      text,
    });
  }

  #settle(id: string): void {
    this.#unsettled.delete(id);
    this.#sendWaiting();
  }

  /** After the input ends, wait until every line has been sent. */
  #finishIfDone(): void {
    if (
      this.#hasLeft &&
      !this.#isAcquiring &&
      this.#sending === undefined &&
      this.#waiting.length === 0 &&
      this.#unsettled.size === 0
    )
      this.#done.resolve(undefined);
  }

  #hide(isHidden: boolean): void {
    if (isHidden === this.#typing.isRaw) return;
    if (this.#options.setRaw === undefined) return;
    this.#typing.isRaw = isHidden;
    this.#options.setRaw(isHidden);
  }

  async #notice(text: string): Promise<void> {
    await this.#print(this.#options.renderer.notice(text));
  }

  async #print(text: string): Promise<void> {
    if (text !== "") await this.#options.print(text);
  }
}
