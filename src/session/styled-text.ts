import { sameStyle, type Style } from "./style.ts";

/** Positions count UTF-16 units, as string indexes do. `end` is not included. */
export interface Span {
  readonly start: number;
  readonly end: number;
  readonly style: Style;
}

/**
 * Something the server sent that is not text, exactly as it was sent:
 * - `style`: fully reflected in the spans.
 * - `return`: a carriage return at the edge of the line.
 * - `unknown`: a whole sequence that was not understood, or only in part.
 * - `broken`: the start of a sequence that never ended. Do not send this to a
 *   terminal.
 */
export interface Control {
  /** It came just before the character at this position. */
  readonly at: number;
  readonly sequence: string;
  readonly meaning: "style" | "return" | "unknown" | "broken";
}

/** Text without escape sequences, and everything needed to put them back. */
export interface StyledText {
  readonly text: string;
  /** In order, without overlaps. Text outside them is plain. */
  readonly spans?: readonly Span[];
  /** In the order they arrived. */
  readonly controls?: readonly Control[];
}

/** The line exactly as the server sent it, without its line ending. */
export function originalText({ text, controls = [] }: StyledText): string {
  let original = "";
  let from = 0;
  for (const { at, sequence } of controls) {
    original += text.slice(from, at) + sequence;
    from = at;
  }
  return original + text.slice(from);
}

/** Roughly how much a span or a control adds to the size of a line. */
const markSize = 16;

/** Text that is still arriving, with its spans and controls. */
export class StyledBuffer {
  #text = "";
  #spans: Span[] = [];
  #controls: Control[] = [];
  #controlLength = 0;

  get length(): number {
    return this.#text.length;
  }

  get text(): string {
    return this.#text;
  }

  /** How much there is besides text. */
  get markup(): number {
    const marks = this.#spans.length + this.#controls.length;
    return this.#controlLength + marks * markSize;
  }

  append(text: string, style: Style): void {
    if (text === "") return;
    const start = this.#text.length;
    this.#text += text;
    if (Object.keys(style).length === 0) return;
    const last = this.#spans.at(-1);
    const end = this.#text.length;
    if (last?.end === start && sameStyle(last.style, style))
      this.#spans[this.#spans.length - 1] = { ...last, end };
    else this.#spans.push({ start, end, style });
  }

  control(sequence: string, meaning: Control["meaning"]): void {
    this.#controls.push({ at: this.#text.length, sequence, meaning });
    this.#controlLength += sequence.length;
  }

  /** Remove and return the first part. */
  take(length: number): StyledBuffer {
    const taken = new StyledBuffer();
    taken.#text = this.#text.slice(0, length);
    this.#text = this.#text.slice(length);
    const spans = this.#spans;
    const controls = this.#controls;
    this.#spans = [];
    this.#controls = [];
    this.#controlLength = 0;
    for (const { start, end, style } of spans) {
      if (start < length)
        taken.#spans.push({ start, end: Math.min(end, length), style });
      if (end > length)
        this.#spans.push({
          start: Math.max(start, length) - length,
          end: end - length,
          style,
        });
    }
    for (const control of controls) {
      const target = control.at < length ? taken : this;
      const at = control.at < length ? control.at : control.at - length;
      target.#controls.push({ ...control, at });
      target.#controlLength += control.sequence.length;
    }
    return taken;
  }

  /**
   * The content, with carriage returns at either edge moved from the text to
   * the controls. Some servers end lines with LF CR or CR CR LF. Once the LF
   * has divided the lines, a CR at an edge is not part of the text.
   */
  finished(): StyledText {
    const raw = this.#text;
    const text = raw.replace(/^\r+|\r+$/g, "");
    const start = text === "" ? 0 : raw.search(/[^\r]/);
    const place = (at: number) =>
      Math.min(Math.max(at - start, 0), text.length);
    const controls = [...this.#controls];
    for (let at = 0; at < raw.length; at++) {
      // Skip the part that stays.
      if (at === start) at += text.length;
      if (at < raw.length)
        controls.push({ at, sequence: "\r", meaning: "return" });
    }
    const isReturn = ({ meaning }: Control) => Number(meaning === "return");
    // A control at the same position came before the character there.
    controls.sort((a, b) => a.at - b.at || isReturn(a) - isReturn(b));
    const spans = this.#spans
      .map(({ start, end, style }) => ({
        start: place(start),
        end: place(end),
        style,
      }))
      .filter(({ start, end }) => start < end);
    return {
      text,
      ...(spans.length > 0 && { spans }),
      ...(controls.length > 0 && {
        controls: controls.map((it) => ({ ...it, at: place(it.at) })),
      }),
    };
  }
}
