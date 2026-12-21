import type { ClientOrigin } from "./event.ts";
import type { PromptSignal } from "../telnet/protocol.ts";
import { applySequence, plain, type Style } from "./style.ts";
import { StyledBuffer, type StyledText } from "./styled-text.ts";

/** What finished a line. */
export type LineEnding =
  | "newline"
  /** The server marked the text as a prompt. */
  | PromptSignal
  /** A client recognized the text as a prompt. */
  | "committed"
  /** The connection ended partway through the line. */
  | "closed"
  /** The line was too long to hold. The next line continues it. */
  | "limit";

export interface Line {
  readonly content: StyledText;
  readonly ending: LineEnding;
  readonly client?: ClientOrigin;
  /** When its first byte arrived, in milliseconds since the epoch. */
  readonly started: number;
}

/** In UTF-16 units, the way a string's length is counted. */
export const maximumLineLength = 64 * 1024;
/** The same for styles and escape sequences, which are counted apart. */
export const maximumLineMarkup = 64 * 1024;

/** Where to cut an overlong line without dividing a surrogate pair. */
function cutPoint(text: string): number {
  const last = text.charCodeAt(maximumLineLength - 1);
  const dividesPair = last >= 0xd800 && last <= 0xdbff;
  return dividesPair ? maximumLineLength - 1 : maximumLineLength;
}

/**
 * Joins decoded text into whole lines, however it was divided on arrival, and
 * works out their styles. The text after the last line is the tail, which stays
 * here until the server, a client that recognizes a prompt, or the end of the
 * connection finishes it. Sending a command does not.
 */
export class LineAssembler {
  #tail = new StyledBuffer();
  /** In force now. It carries over from one line to the next. */
  #style: Style = plain;
  #started: number | undefined;
  readonly #now: () => number;
  readonly #emit: (line: Line) => void;

  /** `now` gives the time at which the current read arrived. */
  constructor(now: () => number, emit: (line: Line) => void) {
    this.#now = now;
    this.#emit = emit;
  }

  /** The unfinished line. Its text can be empty. */
  get tail(): StyledText {
    return this.#tail.finished();
  }

  /** When the unfinished line started, if there is one. */
  get started(): number | undefined {
    return this.#started;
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

  /** Add an escape sequence. A broken one changes nothing but is kept. */
  control(sequence: string, isWhole: boolean): void {
    this.begin();
    if (isWhole) {
      const { style, understood } = applySequence(this.#style, sequence);
      this.#style = style;
      this.#tail.control(sequence, understood ? "style" : "unknown");
    } else this.#tail.control(sequence, "broken");
    if (this.#tail.markup > maximumLineMarkup) this.#finish("limit");
  }

  /**
   * The server sent GA or EOR. With no tail this yields an empty line, because
   * the mark still says that the server is waiting.
   */
  prompt(signal: PromptSignal): void {
    this.#finish(signal);
  }

  /** A client recognized the tail as a prompt. */
  commit(client?: ClientOrigin): void {
    this.#finish("committed", client);
  }

  /** The connection ended. Finish the tail, if there is one. */
  close(): void {
    // A lone CR is left over from an LF CR ending and is not a line.
    const { text, controls = [] } = this.tail;
    if (text !== "" || controls.some(({ meaning }) => meaning !== "return"))
      this.#finish("closed");
  }

  #extend(text: string): void {
    if (text === "") return;
    this.#tail.append(text, this.#style);
    // A CR left over from an LF CR ending does not start the next line.
    if (this.#started === undefined && !/^\r+$/.test(this.#tail.text))
      this.begin();
    while (this.#tail.length > maximumLineLength) {
      const cut = this.#tail.take(cutPoint(this.#tail.text));
      const rest = this.#tail;
      this.#tail = cut;
      this.#finish("limit");
      this.#tail = rest;
      this.begin();
    }
  }

  #finish(ending: LineEnding, client?: ClientOrigin): void {
    const content = this.#tail.finished();
    const started = this.#started ?? this.#now();
    this.#tail = new StyledBuffer();
    this.#started = undefined;
    this.#emit({ content, ending, started, ...(client && { client }) });
  }
}
