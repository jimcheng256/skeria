import { Utf8Filter } from "../telnet/utf8.ts";

const CTRL_C = "\u0003";
const CTRL_D = "\u0004";
const BACKSPACE = /[\b\u007f]/;

/**
 * Turns what the player types into lines. Normally the terminal does the
 * editing and passes on whole lines. While input is hidden it passes on every
 * key, and this does the editing.
 */
export class Typing {
  readonly #utf8 = new Utf8Filter();
  #line = "";
  /** Set while the terminal passes on every key. */
  isRaw = false;

  /** Returns the lines that are complete, and whether the player has left. */
  push(bytes: Uint8Array): { lines: string[]; left: boolean } {
    const lines: string[] = [];
    for (const character of this.#utf8.push(bytes)) {
      if (character === "\n" || (this.isRaw && character === "\r")) {
        lines.push(this.isRaw ? this.#line : this.#line.replace(/\r$/, ""));
        this.#line = "";
      } else if (!this.isRaw) this.#line += character;
      else if (character === CTRL_C) return { lines, left: true };
      else if (character === CTRL_D) {
        if (this.#line === "") return { lines, left: true };
      } else if (BACKSPACE.test(character))
        this.#line = Array.from(this.#line).slice(0, -1).join("");
      else this.#line += character;
    }
    return { lines, left: false };
  }

  /** The input ended. Returns a last line that has no line break. */
  end(): string | undefined {
    const line = this.#line + this.#utf8.end();
    this.#line = "";
    return line === "" ? undefined : line;
  }
}
