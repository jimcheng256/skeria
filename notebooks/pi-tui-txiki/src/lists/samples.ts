import type { Entry } from "./list.ts";

/** Entries like those of a game. The same seed gives the same ones. */
export class Samples {
  #seed: number;
  #seq = 0;

  constructor(seed: number) {
    this.#seed = seed;
  }

  /** A whole number below `limit`. */
  random(limit: number): number {
    this.#seed = (this.#seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((this.#seed / 2_147_483_648) * limit);
  }

  next(): Entry {
    const seq = ++this.#seq;
    const kind = this.random(1_000);
    if (kind < 250) return { seq };
    if (kind < 320) return { seq, text: "" };
    if (kind < 700) return { seq, text: `#${seq} ${this.#words(6)}` };
    if (kind < 800)
      return {
        seq,
        text: `\u001b[3${this.random(8)}m#${seq} ${this.#words(9)}\u001b[0m`,
      };
    if (kind < 830)
      return {
        seq,
        text: `#${seq} ${"市場の広場👋🏽".repeat(1 + this.random(9))}`,
      };
    if (kind < 998)
      return { seq, text: `#${seq} ${this.#words(20 + this.random(60))}` };
    return { seq, text: `#${seq} ${this.#words(400)}` };
  }

  #words(count: number): string {
    const all = [
      "the",
      "road",
      "runs",
      "north",
      "between",
      "low",
      "stone",
      "walls",
      "a",
      "guard",
      "nods",
    ];
    return Array.from(
      { length: count },
      () => all[this.random(all.length)],
    ).join(" ");
  }
}
