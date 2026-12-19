const replacement = "\ufffd";

const notAscii = /[\x80-\xff]/g;

/** Bytes passed to one function call as arguments. */
const pieceBytes = 4_096;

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

  #replaced = 0;

  /** How many times input could not be decoded so far. */
  get replaced(): number {
    return this.#replaced;
  }

  /** Whether part of a character is waiting for the rest. */
  get isHolding(): boolean {
    return this.#bytesNeeded > 0;
  }

  push(bytes: Uint8Array): string {
    let text = "";
    for (let at = 0; at < bytes.length; at += pieceBytes)
      text += this.#decode(bytes.subarray(at, at + pieceBytes));
    return text;
  }

  #decode(bytes: Uint8Array): string {
    // One character per byte. Copying ASCII out of this is much faster than
    // converting it byte by byte.
    const characters = String.fromCharCode(...bytes);
    let text = "";
    let at = 0;
    while (at < bytes.length) {
      if (this.#bytesNeeded === 0) {
        notAscii.lastIndex = at;
        const end = notAscii.exec(characters)?.index ?? bytes.length;
        text += characters.slice(at, end);
        if (end < bytes.length) text += this.#start(bytes[end] as number);
        at = end + 1;
        continue;
      }
      const byte = bytes[at] as number;
      if (byte >= this.#low && byte <= this.#high) {
        text += this.#continue(byte);
        at++;
      } else {
        // The character was cut short. This byte may begin another one, so
        // look at it again.
        this.#bytesNeeded = 0;
        text += this.#replace();
      }
    }
    return text;
  }

  /** The stream ended. A character cut short becomes U+FFFD. */
  end(): string {
    const text = this.isHolding ? this.#replace() : "";
    this.#bytesNeeded = 0;
    return text;
  }

  #replace(): string {
    this.#replaced++;
    return replacement;
  }

  /** Begin a character of more than one byte. */
  #start(byte: number): string {
    if (byte < 0xc2 || byte > 0xf4) return this.#replace();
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
