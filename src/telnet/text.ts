const CR = "\r";

/**
 * Decodes server text incrementally. CR LF becomes "\n" and CR NUL becomes
 * "\r". Terminal styling passes through, and invalid UTF-8 becomes U+FFFD.
 *
 * Only an incomplete character and a final CR are held back, because the next
 * byte decides what they mean. Everything else is returned at once.
 */
export class TextDecoding {
  readonly #decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  #heldReturn = false;

  push(bytes: Uint8Array): string {
    return this.#lines(this.#decoder.decode(bytes, { stream: true }));
  }

  /** Release whatever was held when the stream ended. */
  end(): string {
    const text = this.#lines(this.#decoder.decode());
    const held = this.#heldReturn ? CR : "";
    this.#heldReturn = false;
    return text + held;
  }

  #lines(decoded: string): string {
    if (decoded === "") return "";
    let text = this.#heldReturn ? CR + decoded : decoded;
    this.#heldReturn = text.endsWith(CR);
    if (this.#heldReturn) text = text.slice(0, -1);
    return text.replace(/\r[\n\0]/g, (pair) => (pair === "\r\n" ? "\n" : CR));
  }
}
