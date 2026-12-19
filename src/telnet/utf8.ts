const replacement = "\ufffd";

/**
 * The UTF-8 filter: bytes in, whole code points out. It decides byte by byte,
 * so a character is passed on as soon as its last byte arrives and never
 * sooner. Bytes that cannot form a character become U+FFFD, by the same rules
 * as the standard TextDecoder.
 *
 * The runtime's own TextDecoder is not used, because in txiki.js 26.11.0 one
 * character cut short can corrupt all the non-ASCII text after it.
 */
export class Utf8Filter {
  /** The bits of the unfinished character so far. */
  #point = 0;
  #bytesNeeded = 0;
  /** The range allowed for the next byte, when one is needed. */
  #low = 0x80;
  #high = 0xbf;

  /** Whether part of a character is waiting for the rest. */
  get isHolding(): boolean {
    return this.#bytesNeeded > 0;
  }

  push(bytes: Uint8Array): string {
    let text = "";
    for (const byte of bytes) {
      if (this.#bytesNeeded === 0) text += this.#start(byte);
      else if (byte >= this.#low && byte <= this.#high)
        text += this.#continue(byte);
      else {
        // The character was cut short. This byte may begin another one.
        this.#bytesNeeded = 0;
        text += replacement + this.#start(byte);
      }
    }
    return text;
  }

  /** The stream ended. A character cut short becomes U+FFFD. */
  end(): string {
    const text = this.isHolding ? replacement : "";
    this.#bytesNeeded = 0;
    return text;
  }

  #start(byte: number): string {
    if (byte < 0x80) return String.fromCharCode(byte);
    if (byte < 0xc2 || byte > 0xf4) return replacement;
    this.#bytesNeeded = byte < 0xe0 ? 1 : byte < 0xf0 ? 2 : 3;
    this.#point = byte & (0x3f >> this.#bytesNeeded);
    // The second byte rules out overlong forms, surrogates and values past the
    // end of Unicode.
    this.#low = byte === 0xe0 ? 0xa0 : byte === 0xf0 ? 0x90 : 0x80;
    this.#high = byte === 0xed ? 0x9f : byte === 0xf4 ? 0x8f : 0xbf;
    return "";
  }

  #continue(byte: number): string {
    this.#point = (this.#point << 6) | (byte & 0x3f);
    this.#low = 0x80;
    this.#high = 0xbf;
    this.#bytesNeeded--;
    return this.#bytesNeeded === 0 ? String.fromCodePoint(this.#point) : "";
  }
}
