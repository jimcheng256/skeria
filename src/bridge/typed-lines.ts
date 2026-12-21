import { Utf8Filter } from "../telnet/utf8.ts";

/**
 * The longest line, in UTF-8 bytes, that the kernel accepts as a command once
 * CR LF is added. See `send` in docs/client-protocol.md.
 */
export const maximumTypedBytes = 4 * 1024 - 2;

/** A line that a client typed, or one that was too long to send. */
export type Typed =
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "too-long" };

/** Telnet's erase character and erase line commands. */
export const EC = 247;
export const EL = 248;

/**
 * Turns what a client sends, without its Telnet controls, into lines. A line
 * ends at CR LF, CR NUL, a lone CR or LF. Backspace and DEL remove the last
 * character, for a client that sends every key. Other control characters are
 * dropped. Where reads begin and end changes nothing.
 */
export class TypedLines {
  readonly #utf8 = new Utf8Filter();
  #line = "";
  #bytes = 0;
  #overflowed = false;
  /** A CR ended the last line, so a LF or NUL right after it belongs to it. */
  #afterCr = false;

  push(bytes: Uint8Array): Typed[] {
    const typed: Typed[] = [];
    for (const character of this.#utf8.push(bytes)) {
      if (this.#afterCr) {
        this.#afterCr = false;
        if (character === "\n" || character === "\0") continue;
      }
      if (character === "\r" || character === "\n") {
        typed.push(this.#finish());
        this.#afterCr = character === "\r";
      } else if (character === "\b" || character === "\u007f") this.#erase();
      else if (isPrintable(character)) this.#add(character);
    }
    return typed;
  }

  /** A Telnet command arrived between characters. */
  command(code: number): void {
    if (code === EC) this.#erase();
    else if (code === EL) this.#clear();
    // Any other command, such as NOP, does not change the line. It does not
    // separate a CR from its LF either.
  }

  /**
   * The client has gone. A line without its ending was never entered, so it
   * is dropped.
   */
  end(): void {
    this.#utf8.end();
    this.#clear();
    this.#afterCr = false;
  }

  #add(character: string): void {
    if (this.#overflowed) return;
    const length = utf8Length(character);
    if (this.#bytes + length > maximumTypedBytes) {
      this.#overflowed = true;
      return;
    }
    this.#line += character;
    this.#bytes += length;
  }

  #erase(): void {
    if (this.#overflowed || this.#line === "") return;
    const last = Array.from(this.#line).at(-1) ?? "";
    this.#line = this.#line.slice(0, -last.length);
    this.#bytes -= utf8Length(last);
  }

  #finish(): Typed {
    const typed: Typed = this.#overflowed
      ? { kind: "too-long" }
      : { kind: "line", text: this.#line };
    this.#clear();
    return typed;
  }

  #clear(): void {
    this.#line = "";
    this.#bytes = 0;
    this.#overflowed = false;
  }
}

/** Tabs are kept. Other C0 and C1 controls, and NUL, are not. */
function isPrintable(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return (
    code === 9 ||
    (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f))
  );
}

function utf8Length(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}
