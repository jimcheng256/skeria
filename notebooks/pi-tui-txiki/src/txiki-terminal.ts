import type { Terminal } from "@earendil-works/pi-tui";
import { setKittyProtocolActive } from "@earendil-works/pi-tui/dist/keys.js";
import { StdinBuffer } from "@earendil-works/pi-tui/dist/stdin-buffer.js";

/** What this uses of txiki.js. The spike does not install its types. */
export interface Txiki {
  readonly args: string[];
  readonly pid: number;
  readonly stdin: ReadableStream<Uint8Array> & {
    readonly isTerminal: boolean;
    setRawMode(isRaw: boolean): void;
  };
  readonly stdout: WritableStream<Uint8Array> & {
    readonly isTerminal: boolean;
    readonly width: number;
    readonly height: number;
  };
  addSignalListener(signal: string, listener: () => void): void;
  removeSignalListener(signal: string, listener: () => void): void;
  exit(code: number): never;
}
export const txiki = (globalThis as unknown as { tjs: Txiki }).tjs;

const encoder = new TextEncoder();
/** Ask for all keys to be distinguishable, and what the terminal then does. */
const askForKeys = "\u001b[>7u\u001b[?u\u001b[c";

/** The terminal that the program runs in, for Pi TUI on txiki.js. */
export class TxikiTerminal implements Terminal {
  kittyProtocolActive = false;
  /** From a key to the text that it was drawn with, in milliseconds. */
  readonly delays: number[] = [];
  #typedAt: number | undefined;
  readonly #writer = txiki.stdout.getWriter();
  readonly #reader = txiki.stdin.getReader();
  readonly #onEnd: () => void;
  readonly #onError: (error: unknown) => void;
  #keys: StdinBuffer | undefined;
  #input: (data: string) => void = () => undefined;
  #resized: () => void = () => undefined;
  #isReading = false;
  #hasOtherKeys = false;
  /** Settles when all that was written has reached the terminal. */
  #written: Promise<void> = Promise.resolve();

  constructor(onEnd: () => void, onError: (error: unknown) => void) {
    this.#onEnd = onEnd;
    this.#onError = onError;
  }

  get columns(): number {
    return txiki.stdout.width || 80;
  }

  get rows(): number {
    return txiki.stdout.height || 24;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.#input = onInput;
    this.#resized = () => {
      try {
        onResize();
      } catch (error) {
        this.#onError(error);
      }
    };
    txiki.stdin.setRawMode(true);
    txiki.addSignalListener("SIGWINCH", this.#resized);
    const keys = new StdinBuffer({ escapeTimeout: 10 });
    keys.on("data", (key: string) => {
      this.#receive(key);
    });
    keys.on("paste", (text: string) => {
      this.#typedAt = performance.now();
      this.#input(`\u001b[200~${text}\u001b[201~`);
    });
    this.#keys = keys;
    this.write(`\u001b[?2004h${askForKeys}`);
    if (!this.#isReading) void this.#read();
  }

  /** Restore it. Wait for `flushed` before leaving the program. */
  stop(): void {
    if (this.#keys === undefined) return;
    this.#keys.destroy();
    this.#keys = undefined;
    this.#input = () => undefined;
    txiki.removeSignalListener("SIGWINCH", this.#resized);
    this.write(
      `\u001b[?2004l\u001b[<u${this.#hasOtherKeys ? "\u001b[>4;0m" : ""}`,
    );
    this.kittyProtocolActive = false;
    this.#hasOtherKeys = false;
    setKittyProtocolActive(false);
    txiki.stdin.setRawMode(false);
  }

  get flushed(): Promise<void> {
    return this.#written;
  }

  write(data: string): void {
    // The terminal may be gone. There is nobody to tell.
    this.#written = this.#writer
      .write(encoder.encode(data))
      .catch(() => undefined);
    if (this.#typedAt === undefined || !data.includes("\u001b[2K")) return;
    const typedAt = this.#typedAt;
    this.#typedAt = undefined;
    void this.#written.then(() => {
      this.delays.push(performance.now() - typedAt);
    });
  }

  drainInput = (): Promise<void> => Promise.resolve();

  moveBy(lines: number): void {
    if (lines !== 0)
      this.write(`\u001b[${Math.abs(lines)}${lines > 0 ? "B" : "A"}`);
  }

  hideCursor = (): void => {
    this.write("\u001b[?25l");
  };
  showCursor = (): void => {
    this.write("\u001b[?25h");
  };
  clearLine = (): void => {
    this.write("\u001b[K");
  };
  clearFromCursor = (): void => {
    this.write("\u001b[J");
  };
  clearScreen = (): void => {
    this.write("\u001b[2J\u001b[H");
  };
  setTitle = (): void => undefined;
  setProgress = (): void => undefined;
  setProgramStatus = (): void => undefined;

  #receive(key: string): void {
    // eslint-disable-next-line no-control-regex
    const flags = /^\u001b\[\?(\d+)u$/.exec(key)?.[1];
    if (flags !== undefined) {
      this.kittyProtocolActive = flags !== "0";
      setKittyProtocolActive(this.kittyProtocolActive);
      return;
    }
    // eslint-disable-next-line no-control-regex
    if (/^\u001b\[\?[\d;]*c$/.test(key)) {
      // Every terminal answers this. Try an older way if it was the only one.
      if (!this.kittyProtocolActive) {
        this.write("\u001b[>4;2m");
        this.#hasOtherKeys = true;
      }
      return;
    }
    this.#typedAt ??= performance.now();
    this.#input(key);
  }

  async #read(): Promise<void> {
    this.#isReading = true;
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        this.#keys?.process(decoder.decode(value, { stream: true }));
      }
      this.#onEnd();
    } catch (error) {
      this.#onError(error);
    }
  }
}
