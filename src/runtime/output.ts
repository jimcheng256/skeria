import { hasCode } from "./errors.ts";

/** How much may wait for the reader before write() waits too. */
const maximumPending = 64 * 1024;

/** How long to wait for a reader that is not keeping up. */
const retryMilliseconds = 5;

/**
 * Output for commands. Unlike tjs.stdout, it loses nothing on exit if flushed,
 * and waits for a slow reader. What arrives during one write goes out together
 * in the next. The kernel itself must not use it after starting, because it can
 * wait forever.
 */
export class Output {
  readonly #file: tjs.FileHandle;
  readonly #encoder = new TextEncoder();
  readonly #failure = Promise.withResolvers<never>();
  #pending = "";
  #draining: Promise<void> | undefined;

  private constructor(file: tjs.FileHandle) {
    this.#file = file;
    this.#failure.promise.catch(() => undefined);
  }

  static async open(): Promise<Output> {
    return new Output(await tjs.open("/dev/stdout", "a"));
  }

  /** Rejects when a write fails, such as when the reader has left. */
  get failed(): Promise<never> {
    return this.#failure.promise;
  }

  async write(text: string): Promise<void> {
    this.#pending += text;
    this.#draining ??= this.#drain();
    if (this.#pending.length > maximumPending) await this.flush();
  }

  /** Wait until the reader has everything. */
  async flush(): Promise<void> {
    if (this.#draining !== undefined)
      await Promise.race([this.#draining, this.failed]);
  }

  /**
   * A pipe can be in non-blocking mode, because it is shared with whoever made
   * it and with the runtime's own tjs.stdout. Then a full one is an error rather
   * than a wait, so wait here. Returns how much was written.
   */
  async #writeSome(bytes: Uint8Array): Promise<number> {
    try {
      return await this.#file.write(bytes);
    } catch (error) {
      if (!hasCode(error, "EAGAIN")) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMilliseconds));
      return 0;
    }
  }

  async #drain(): Promise<void> {
    try {
      while (this.#pending !== "") {
        const bytes = this.#encoder.encode(this.#pending);
        this.#pending = "";
        for (let at = 0; at < bytes.length;)
          at += await this.#writeSome(bytes.subarray(at));
      }
      this.#draining = undefined;
    } catch (error) {
      // It stays marked as draining, so nothing more is written.
      this.#failure.reject(error);
    }
  }
}
