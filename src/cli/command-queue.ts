import type { Message } from "../service/messages.ts";
import type { SessionEvent } from "../session/event.ts";
import {
  maximumCommandBacklog,
  maximumCommandBytes,
} from "../session/session.ts";

/**
 * How many commands may be on their way. Few enough that even the longest ones
 * fit in the kernel's backlog.
 */
const maximumUnsettled = maximumCommandBacklog / maximumCommandBytes;

export interface Command {
  readonly text: string;
  /** It was typed while the game hid input, so never show it. */
  readonly isHidden?: boolean;
}

/** What became of the commands that were on their way when a socket was lost. */
export interface Rejoined {
  /** The kernel accepted them, and wrote them to the game. */
  readonly sent: number;
  /** They may or may not have reached the game. */
  readonly uncertain: number;
  /** They were not sent, and have been refused, so they can be typed again. */
  readonly returned: number;
}

export interface CommandQueueOptions {
  readonly request: (op: string, fields: object) => Promise<void>;
  /** A command was not sent. Nothing sends it again. */
  readonly refused: (command: Command, reason: string) => void | Promise<void>;
  /** Every command has been sent or refused. */
  readonly idle: () => void;
  /** The kernel cannot be reached. */
  readonly failed: (error: unknown) => void;
}

/**
 * A client's control, and the commands it has yet to send. They leave one at a
 * time, in the order in which they were added. The owner reads the messages
 * from the kernel and passes on those that concern control and commands.
 */
export class CommandQueue {
  readonly #options: CommandQueueOptions;
  /** Starts every request ID, so that it is unique among all clients. */
  readonly #prefix = crypto.randomUUID();
  readonly #waiting: Command[] = [];
  readonly #unsettled = new Map<string, Command>();
  /** While lost: what the kernel did with each command, by request ID. */
  readonly #accepted = new Map<number, string>();
  readonly #outcomes = new Map<string, "written" | "discarded" | "uncertain">();
  #isLost = false;
  #count = 0;
  #grant: number | undefined;
  #isAcquiring = false;
  #sending: Promise<void> | undefined;

  constructor(options: CommandQueueOptions) {
    this.#options = options;
  }

  get hasControl(): boolean {
    return this.#grant !== undefined;
  }

  /** Control was asked for, so commands wait for the answer. */
  get isAcquiring(): boolean {
    return this.#isAcquiring;
  }

  get isIdle(): boolean {
    return (
      !this.#isAcquiring &&
      this.#sending === undefined &&
      this.#waiting.length === 0 &&
      this.#unsettled.size === 0
    );
  }

  /** Whether this client sent the command with this request ID. */
  isOwn(request: string | undefined): boolean {
    return request?.startsWith(this.#prefix) === true;
  }

  add(command: Command): void {
    this.#waiting.push(command);
    this.#sendWaiting();
  }

  async acquire(takeover: boolean): Promise<void> {
    this.#isAcquiring = true;
    await this.#options.request("acquire", { takeover });
  }

  /** The answer to acquire(): a grant, or none if it was refused. */
  acquired(grant?: number): void {
    this.#isAcquiring = false;
    this.#grant = grant;
    this.#sendWaiting();
  }

  async release(): Promise<void> {
    const grant = this.#grant;
    if (grant === undefined) return;
    this.#grant = undefined;
    await this.#options.request("release", { grant });
  }

  /** Control was lost. Returns false if that was an earlier grant. */
  revoked(grant: number): boolean {
    if (grant !== this.#grant) return false;
    this.#grant = undefined;
    return true;
  }

  /**
   * The session is over. What was on its way may have arrived, and the rest is
   * refused.
   */
  ended(): void {
    this.#unsettled.clear();
    this.#isLost = false;
    this.#accepted.clear();
    this.#outcomes.clear();
    this.acquired();
  }

  settled(id: string): void {
    this.#unsettled.delete(id);
    this.#sendWaiting();
  }

  /**
   * The socket was lost, but the session may go on. Keep what was on its way,
   * and send nothing until it is rejoined or has ended.
   */
  lost(): void {
    this.#isLost = true;
    this.#grant = undefined;
    this.#isAcquiring = false;
    this.#accepted.clear();
    this.#outcomes.clear();
  }

  /** While lost, an event of the session that may tell what became of one. */
  observe(event: SessionEvent): void {
    if (!this.#isLost) return;
    if (event.kind === "input" && event.request !== undefined) {
      if (!this.#unsettled.has(event.request)) return;
      this.#accepted.set(event.seq, event.request);
      this.#outcomes.set(event.request, "written");
    } else if (event.kind === "input-failed") {
      const id = this.#accepted.get(event.input);
      if (id !== undefined) this.#outcomes.set(id, event.outcome);
    }
  }

  /**
   * The session was rejoined, and every event since the socket was lost has
   * been observed, unless `isComplete` is false. Settle what was on its way:
   * what the kernel never accepted, or discarded, is refused so that it can be
   * typed again. Without all of the events, a command without an outcome may
   * have been sent.
   */
  async rejoined(isComplete: boolean): Promise<Rejoined> {
    let [sent, uncertain, returned] = [0, 0, 0];
    const unsettled = [...this.#unsettled];
    const waiting = this.#waiting.splice(0);
    this.#unsettled.clear();
    this.#isLost = false;
    for (const [id, command] of unsettled) {
      const outcome =
        this.#outcomes.get(id) ?? (isComplete ? "discarded" : "uncertain");
      if (outcome === "written") sent++;
      else if (outcome === "uncertain") uncertain++;
      else {
        returned++;
        await this.#options.refused(command, "the session was lost");
      }
    }
    for (const command of waiting) {
      returned++;
      await this.#options.refused(command, "the session was lost");
    }
    this.#accepted.clear();
    this.#outcomes.clear();
    if (this.isIdle) this.#options.idle();
    return { sent, uncertain, returned };
  }

  /** Returns false if the error is not about a command. */
  async rejected({
    id,
    message,
  }: Extract<Message, { type: "error" }>): Promise<boolean> {
    const command = id === undefined ? undefined : this.#unsettled.get(id);
    if (id === undefined || command === undefined) return false;
    await this.#options.refused(command, message);
    this.settled(id);
    return true;
  }

  get #canSend(): boolean {
    return (
      !this.#isLost &&
      this.#waiting.length > 0 &&
      !this.#isAcquiring &&
      this.#unsettled.size < maximumUnsettled
    );
  }

  #sendWaiting(): void {
    this.#sending ??= (async () => {
      while (this.#canSend) {
        const command = this.#waiting.shift();
        if (command !== undefined) await this.#send(command);
      }
    })()
      .catch((error: unknown) => {
        this.#options.failed(error);
      })
      .finally(() => {
        this.#sending = undefined;
        // Something may have changed just after the loop ended.
        if (this.#canSend) this.#sendWaiting();
        else if (this.isIdle) this.#options.idle();
      });
  }

  async #send(command: Command): Promise<void> {
    if (this.#grant === undefined) {
      await this.#options.refused(command, "you do not have control");
      return;
    }
    const id = `${this.#prefix}-${++this.#count}`;
    this.#unsettled.set(id, command);
    const { text } = command;
    await this.#options.request("send", { id, grant: this.#grant, text });
  }
}
