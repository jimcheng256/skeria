import type { Terminal } from "@earendil-works/pi-tui";

/** A pretend terminal that keeps what is written and can be typed into. */
export class RecordingTerminal implements Terminal {
  columns: number;
  rows: number;
  readonly kittyProtocolActive = false;
  written = "";
  #input: (data: string) => void = () => undefined;
  #resized: () => void = () => undefined;

  constructor(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.#input = onInput;
    this.#resized = onResize;
  }

  stop(): void {
    this.write("<stop>");
  }

  type(data: string): void {
    this.#input(data);
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.#resized();
  }

  write(data: string): void {
    this.written += data;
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
}
