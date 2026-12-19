const CR = "\r";

/**
 * The line-ending filter: CR LF becomes "\n" and CR NUL becomes "\r". Other
 * text, including terminal styling, passes through. A final CR waits here,
 * because the next character decides what it means.
 */
export class NewlineFilter {
  #heldReturn = false;

  push(input: string): string {
    if (input === "") return "";
    let text = this.#heldReturn ? CR + input : input;
    this.#heldReturn = text.endsWith(CR);
    if (this.#heldReturn) text = text.slice(0, -1);
    return text.replace(/\r[\n\0]/g, (pair) => (pair === "\r\n" ? "\n" : CR));
  }

  /** Something other than text follows, so a waiting CR stands alone. */
  end(): string {
    const text = this.#heldReturn ? CR : "";
    this.#heldReturn = false;
    return text;
  }
}
