import type { Terminal } from "@earendil-works/pi-tui";
import { setKittyProtocolActive } from "@earendil-works/pi-tui/dist/keys.js";
import { StdinBuffer } from "@earendil-works/pi-tui/dist/stdin-buffer.js";
import { readPieces } from "../split-lines.ts";
import { Utf8Filter } from "../telnet/utf8.ts";

const encoder = new TextEncoder();
/**
 * Ask for all keys to be distinguishable (1) and for what they are without
 * Shift (4), and then what the terminal does. Do not ask for releases (2),
 * because Pi TUI's matchesKey() takes one for another press.
 */
const askForKeys = "\u001b[>5u\u001b[?u\u001b[c";

/** The terminal that the program runs in, for Pi TUI on txiki.js. */
export class ScreenTerminal implements Terminal {
  kittyProtocolActive = false;
  readonly #writer = tjs.stdout.getWriter();
  readonly #onEnd: () => void;
  readonly #onError: (error: unknown) => void;
  #keys: StdinBuffer | undefined;
  #input: (data: string) => void = () => undefined;
  #resized: () => void = () => undefined;
  /** Called after Pi TUI has heard of a new size. */
  onResized: () => void = () => undefined;
  #isReading = false;
  #hasOtherKeys = false;
  /** Settles when all that was written has reached the terminal. */
  #written: Promise<void> = Promise.resolve();

  constructor(onEnd: () => void, onError: (error: unknown) => void) {
    this.#onEnd = onEnd;
    this.#onError = onError;
  }

  get columns(): number {
    return tjs.stdout.width || 80;
  }

  get rows(): number {
    return tjs.stdout.height || 24;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.#input = onInput;
    this.#resized = () => {
      try {
        onResize();
        this.onResized();
      } catch (error) {
        this.#onError(error);
      }
    };
    tjs.stdin.setRawMode(true);
    tjs.addSignalListener("SIGWINCH", this.#resized);
    const keys = new StdinBuffer({ escapeTimeout: 10 });
    // Its type comes from Node, which the types here do not have.
    const events = keys as unknown as {
      on(name: "data" | "paste", listener: (text: string) => void): void;
    };
    events.on("data", (key: string) => {
      this.#receive(key);
    });
    events.on("paste", (text: string) => {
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
    tjs.removeSignalListener("SIGWINCH", this.#resized);
    this.write(
      `\u001b[?2004l\u001b[<u${this.#hasOtherKeys ? "\u001b[>4;0m" : ""}`,
    );
    this.kittyProtocolActive = false;
    this.#hasOtherKeys = false;
    setKittyProtocolActive(false);
    tjs.stdin.setRawMode(false);
  }

  get flushed(): Promise<void> {
    return this.#written;
  }

  write(data: string): void {
    // The terminal may be gone. There is nobody to tell.
    this.#written = this.#writer
      .write(encoder.encode(data))
      .catch(() => undefined);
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
    this.#input(key);
  }

  async #read(): Promise<void> {
    this.#isReading = true;
    const decoder = new Utf8Filter();
    try {
      for await (const bytes of readPieces(tjs.stdin)) {
        const text = decoder.push(bytes);
        if (text !== "") this.#keys?.process(text);
      }
      this.#onEnd();
    } catch (error) {
      this.#onError(error);
    }
  }
}
