import type { Message } from "../service/messages.ts";
import { readPieces } from "../split-lines.ts";
import { CommandQueue } from "./command-queue.ts";
import { hidesInput } from "./hidden-input.ts";
import type { KernelClient } from "./kernel-client.ts";
import { readableKinds, takeoverNotice, type Renderer } from "./render.ts";
import { Typing } from "./typing.ts";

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
  /** The kernel's hello has been read already. */
  readonly isGreeted?: boolean;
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
  readonly #commands: CommandQueue;
  #hasLeft = false;
  readonly #done = Promise.withResolvers<undefined>();

  constructor(options: PlayOptions) {
    this.#options = options;
    this.#commands = new CommandQueue({
      request: (op, fields) => options.client.request(op, fields),
      refused: (_command, reason) => this.#notice(`-- not sent: ${reason}`),
      idle: () => {
        this.#finishIfDone();
      },
      failed: (error) => {
        this.#done.reject(error);
      },
    });
  }

  async run(): Promise<void> {
    const { client, last, isGreeted = false } = this.#options;
    if (!isGreeted) await client.expect("hello");
    await client.identify("ske play --plain");
    await client.request("status");
    const { status } = await client.expect("status");
    this.#hide(status.serverEchoes);
    await client.request("subscribe", { last, kinds: readableKinds });
    if (status.connection.name === "connected")
      await this.#commands.acquire(this.#options.takeover);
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
        this.#commands.acquired(message.grant);
        return;
      case "revoked":
        if (
          this.#commands.revoked(message.grant) &&
          message.reason === "takeover"
        )
          await this.#notice(`-- ${takeoverNotice(message.by)}`);
        return;
      case "settled":
        this.#commands.settled(message.id);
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
      this.#commands.isOwn(message.event.request);
    if (!isOwn) await this.#print(this.#options.renderer.render(message));
  }

  async #watch({ event, replay }: Extract<Message, { type: "event" }>) {
    const isHidden = hidesInput(event);
    if (isHidden !== undefined) this.#hide(isHidden);
    // Control ended with the last connection, so nobody has it now.
    if (event.kind === "connection" && event.state === "open" && !replay)
      await this.#commands.acquire(false);
  }

  async #refused(error: Extract<Message, { type: "error" }>): Promise<void> {
    if (error.id === "acquire") {
      if (error.code === "control-held")
        await this.#notice(
          "-- only watching: another client has control. Use --take to take it",
        );
      this.#commands.acquired();
      return;
    }
    if (!(await this.#commands.rejected(error))) throw new Error(error.message);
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
    this.#commands.add({ text: line });
  }

  /** After the input ends, wait until every line has been sent. */
  #finishIfDone(): void {
    if (this.#hasLeft && this.#commands.isIdle) this.#done.resolve(undefined);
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
