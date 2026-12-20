import { wrapEntry, type Entry, type OutputList, type Place } from "./list.ts";

/**
 * List B: one array of finished rows, which only grows at the end. It keeps a
 * limited number of entries, and wraps all of them again when the width changes.
 */
export class GrowingList implements OutputList {
  readonly #limit: number;
  #place: Place | undefined;
  #entries: Entry[] = [];
  /** How many rows each entry takes. */
  #heights: number[] = [];
  #rows: string[] = [];
  #width = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  attach(place: Place): void {
    this.#place = place;
  }

  add(entry: Entry): void {
    this.#entries.push(entry);
    if (this.#width === 0) return;
    this.#append(entry);
    // Removing from the front moves everything, so do it rarely.
    if (this.#entries.length > this.#limit * 1.1) this.#trim();
  }

  render(width: number): string[] {
    if (width !== this.#width) this.#wrapAll(width);
    return this.#rows;
  }

  invalidate(): void {
    // Finished rows do not depend on anything but the width.
  }

  #append(entry: Entry): void {
    const rows = wrapEntry(entry, this.#width);
    this.#heights.push(rows.length);
    for (const row of rows) this.#rows.push(row);
  }

  #trim(): void {
    const count = this.#entries.length - this.#limit;
    let rows = 0;
    for (let index = 0; index < count; index++)
      rows += this.#heights[index] ?? 0;
    this.#entries = this.#entries.slice(count);
    this.#heights = this.#heights.slice(count);
    this.#rows.splice(0, rows);
    const scroll = this.#place?.scroll;
    if (scroll !== undefined && !scroll.isFollowingEnd)
      this.#moveTo(Math.max(0, scroll.scrollTop - rows), scroll.viewportHeight);
  }

  #wrapAll(width: number): void {
    const scroll = this.#place?.scroll;
    const isPinned = this.#width > 0 && scroll?.isFollowingEnd === false;
    let [top, row] = [0, isPinned ? scroll.scrollTop : 0];
    if (isPinned)
      for (; row >= (this.#heights[top] ?? Infinity); top++)
        row -= this.#heights[top] ?? 0;

    if (this.#entries.length > this.#limit) {
      top -= this.#entries.length - this.#limit;
      this.#entries = this.#entries.slice(-this.#limit);
    }
    this.#width = width;
    this.#heights = [];
    this.#rows.length = 0;
    let before = 0;
    for (const [index, entry] of this.#entries.entries()) {
      if (index === top) before = this.#rows.length;
      this.#append(entry);
    }
    if (isPinned && top >= 0)
      // The height may be an old one while rendering. The right one follows.
      this.#moveTo(before + Math.min(row, (this.#heights[top] ?? 1) - 1), 0);
  }

  #moveTo(top: number, viewportHeight: number): void {
    const { scroll, draw } = this.#place as Place;
    // Its limit has to be brought up to date first.
    scroll.updateLayout(this.#rows.length, viewportHeight, draw);
    scroll.scrollTo(top);
  }
}
