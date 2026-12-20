import type { Message } from "../service/messages.ts";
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
    this.acquired();
  }

  settled(id: string): void {
    this.#unsettled.delete(id);
    this.#sendWaiting();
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
