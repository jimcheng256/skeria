const ESC = "\u001b";
const BEL = "\u0007";

/** The longest sequence to wait for, in UTF-16 units. */
export const maximumEscapeLength = 4_096;

export interface EscapeObserver {
  text(text: string): void;
  /** A whole sequence, or the start of one that was never completed. */
  control(sequence: string, isWhole: boolean): void;
}

/**
 * - `escape`: after ESC.
 * - `intermediate`: after `ESC (` and similar, which take one more character.
 * - `control`: after `ESC [`, up to a final character such as the "m" of colors.
 * - `string`: such as a window title, up to BEL or `ESC \`.
 */
type State = "ground" | "escape" | "intermediate" | "control" | "string";

/**
 * The escape-sequence filter: separates terminal escape sequences from text. It
 * passes text on at once, and a sequence only when it is whole. It does not
 * interpret them. Anything that cannot belong to the sequence ends it, so a
 * broken one cannot hide the text after it.
 */
export class EscapeFilter {
  #state: State = "ground";
  #held = "";
  readonly #observer: EscapeObserver;

  constructor(observer: EscapeObserver) {
    this.#observer = observer;
  }

  get isHolding(): boolean {
    return this.#state !== "ground";
  }

  push(text: string): void {
    let at = 0;
    while (at < text.length) {
      if (this.#state === "ground") {
        const found = text.indexOf(ESC, at);
        const end = found === -1 ? text.length : found;
        if (end > at) this.#observer.text(text.slice(at, end));
        if (found === -1) return;
        this.#state = "escape";
        this.#held = ESC;
        at = found + 1;
      } else if (this.#accept(text.charAt(at))) at++;
      else this.#abandon(); // Look at the character again as ordinary text.
    }
  }

  /** The stream ended. */
  end(): void {
    // What was held may itself end with the start of another sequence.
    while (this.isHolding) this.#abandon();
  }

  /** Add one character. Returns false if it cannot belong to the sequence. */
  #accept(character: string): boolean {
    const code = character.charCodeAt(0);
    if (this.#held.length >= maximumEscapeLength) return false;
    let next: State | undefined;
    switch (this.#state) {
      case "escape":
        if (character === "[") next = "control";
        else if ("]PX^_".includes(character)) next = "string";
        else if (code >= 0x20 && code <= 0x2f) next = "intermediate";
        else if (code >= 0x30 && code <= 0x7e) next = "ground";
        break;
      case "intermediate":
        if (code >= 0x20 && code <= 0x2f) next = "intermediate";
        else if (code >= 0x30 && code <= 0x7e) next = "ground";
        break;
      case "control":
        if (code >= 0x20 && code <= 0x3f) next = "control";
        else if (code >= 0x40 && code <= 0x7e) next = "ground";
        break;
      case "string":
        if (this.#held.length > 2 && this.#held.endsWith(ESC))
          next = character === "\\" ? "ground" : undefined;
        else if (character === BEL) next = "ground";
        else if (character !== "\n" && character !== "\r") next = "string";
        break;
    }
    if (next === undefined) return false;
    this.#state = next;
    this.#held += character;
    if (next === "ground") {
      const sequence = this.#held;
      this.#held = "";
      this.#observer.control(sequence, true);
    }
    return true;
  }

  #abandon(): void {
    // An ESC inside a string may begin a sequence of its own.
    const restarts = this.#held.length > 1 && this.#held.endsWith(ESC);
    const broken = restarts ? this.#held.slice(0, -1) : this.#held;
    this.#held = restarts ? ESC : "";
    this.#state = restarts ? "escape" : "ground";
    this.#observer.control(broken, false);
  }
}
