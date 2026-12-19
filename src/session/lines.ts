import type { PromptSignal } from "../telnet/protocol.ts";

/** What finished a line. */
export type LineEnding =
  | "newline"
  /** The server marked the text as a prompt. */
  | PromptSignal
  /** The connection ended partway through the line. */
  | "closed"
  /** The line was too long to hold. The next line continues it. */
  | "limit";

export interface Line {
  readonly text: string;
  readonly ending: LineEnding;
  /** When its first byte arrived, in milliseconds since the epoch. */
  readonly started: number;
}

/** In UTF-16 units, the way a string's length is counted. */
export const maximumLineLength = 64 * 1024;

/** Where to cut an overlong line without dividing a surrogate pair. */
function cutPoint(text: string): number {
  const last = text.charCodeAt(maximumLineLength - 1);
  const dividesPair = last >= 0xd800 && last <= 0xdbff;
  return dividesPair ? maximumLineLength - 1 : maximumLineLength;
}

/**
 * Some servers end lines with LF CR or CR CR LF. Once the LF has divided the
 * lines, a CR at either edge means nothing. One inside a line is kept.
 */
function trimReturns(text: string): string {
  return text.replace(/^\r+|\r+$/g, "");
}

/**
 * Joins decoded text into whole lines, however it was divided on arrival. The
 * text after the last line is the tail, which stays here until the server or the
 * end of the connection finishes it. Nothing the player does divides a line.
 */
export class LineAssembler {
  #tail = "";
  #started: number | undefined;
  readonly #now: () => number;
  readonly #emit: (line: Line) => void;

  /** `now` gives the time at which the current read arrived. */
  constructor(now: () => number, emit: (line: Line) => void) {
    this.#now = now;
    this.#emit = emit;
  }

  /** The unfinished line, or an empty string. */
  get tail(): string {
    return trimReturns(this.#tail);
  }

  /** Note that a line has started, although none of its text is decoded yet. */
  begin(): void {
    this.#started ??= this.#now();
  }

  /** Add text in which every line break is already "\n". */
  push(text: string): void {
    let start = 0;
    for (;;) {
      const end = text.indexOf("\n", start);
      this.#extend(end === -1 ? text.slice(start) : text.slice(start, end));
      if (end === -1) return;
      this.#finish("newline");
      start = end + 1;
    }
  }

  /**
   * The server sent GA or EOR. With no tail this yields an empty line, because
   * the mark still says that the server is waiting.
   */
  prompt(signal: PromptSignal): void {
    this.#finish(signal);
  }

  /** The connection ended. Finish the tail, if there is one. */
  close(): void {
    if (this.tail !== "") this.#finish("closed");
  }

  #extend(text: string): void {
    if (text === "") return;
    this.#tail += text;
    // A CR left over from an LF CR ending does not start the next line.
    if (this.tail !== "") this.begin();
    while (this.#tail.length > maximumLineLength) {
      const at = cutPoint(this.#tail);
      const rest = this.#tail.slice(at);
      this.#tail = this.#tail.slice(0, at);
      this.#finish("limit");
      this.#tail = rest;
      this.begin();
    }
  }

  #finish(ending: LineEnding): void {
    const text = trimReturns(this.#tail);
    const started = this.#started ?? this.#now();
    this.#tail = "";
    this.#started = undefined;
    this.#emit({ text, ending, started });
  }
}
