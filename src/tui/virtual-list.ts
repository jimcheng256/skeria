import type { Component } from "@earendil-works/pi-tui";
import type { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import {
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui/dist/utils.js";

/** One event of a session. Many have no text and take no space. */
export interface Entry {
  readonly text?: string;
  /** Last sequence represented by this entry, including the end of a gap. */
  readonly through?: number;
  /**
   * A divider that fills each of its rows: on a background color, or, for
   * terminals without color, with a dim rule.
   */
  readonly banner?: "shade" | "rule";
}

/** Where a list is shown. */
export interface Place {
  readonly scroll: ScrollView;
  /** At least as many rows as can be visible. */
  readonly rows: () => number;
  /** Ask for a frame, for a change that came without one. */
  readonly draw: () => void;
}

const withoutTabs = (text: string) => text.replaceAll("\t", "    ");

/** The rows an entry takes. An empty line still takes one. */
export function wrapEntry({ text, banner }: Entry, width: number): string[] {
  if (text === undefined) return [];
  if (banner !== undefined) return fill(text, banner, width);
  if (text === "") return [""];
  return wrapTextWithAnsi(withoutTabs(text), width);
}

const shade = (text: string) => `\u001b[48;5;236m${text}\u001b[49m`;
const rule = (text: string) => `\u001b[2m${text}\u001b[22m`;

/** Each row of a banner is exactly as wide as the list. */
function fill(text: string, banner: "shade" | "rule", width: number) {
  const [padding, style] = banner === "shade" ? [" ", shade] : ["─", rule];
  const rows = text === "" ? [""] : wrapTextWithAnsi(withoutTabs(text), width);
  return rows.map((row) =>
    style(row + padding.repeat(Math.max(0, width - visibleWidth(row)))),
  );
}

/** How long the width must stay the same before the rest is wrapped again. */
const settleMilliseconds = 150;
/** How long to wrap before letting anything else happen. */
const batchMilliseconds = 4;
/** Entries are counted in blocks, so that finding a row does not visit all. */
const blockSize = 256;

/** A row of the screen, as a place in an entry. It survives a new width. */
interface Position {
  readonly entry: number;
  readonly row: number;
}

/**
 * The output of a session. Only the newest entries and the visible ones are wrapped. The height
 * of any other entry is estimated from its length until somebody sees it.
 *
 * ScrollView reads the length of what render() returns and then the visible
 * rows. So that is not a real array, and reading its length first wraps
 * whatever is about to be shown. Wrapping never moves what is on the screen:
 * the view is held by the entry at its top, and not by the number of a row.
 */
export class VirtualList implements Component {
  /** Invoked when the viewport is settled against the list's current rows. */
  onViewportSettled?: () => void;
  readonly #cacheLimit: number;
  readonly #settleTime: number;
  #place: Place | undefined;
  readonly #entries: Entry[] = [];
  /** How wide each entry is without wrapping. */
  readonly #cells: number[] = [];
  readonly #heights: number[] = [];
  /** Whether the height is right for this width, and not an estimate. */
  readonly #isKnown: boolean[] = [];
  readonly #blocks: number[] = [];
  #total = 0;
  #width = 0;
  #first = 0;
  /**
   * Where the current section begins. Older pages go here, after the output of
   * earlier sections. Never before #first in effect.
   */
  #section = 0;
  /** Wrapped rows by entry, the least recently used first. */
  readonly #cache = new Map<number, string[]>();
  /** What was at the top when the view was last settled, and its row then. */
  #top: Position = { entry: 0, row: 0 };
  #topRow = 0;
  #settledFor = "";
  #wasFollowing: boolean | undefined = true;
  #unfinished: Entry | undefined;
  #apart: { entry: number; width: number; rows: string[] } | undefined;
  /** The last row that was looked up, because they are read in order. */
  #found: { at: number; position: Position } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  readonly #rows = new Proxy<string[]>([], {
    get: (target, key) => {
      if (key === "length") return this.#settle();
      const at = typeof key === "string" ? Number(key) : Number.NaN;
      return Number.isInteger(at)
        ? this.#rowAt(at)
        : (Reflect.get(target, key) as unknown);
    },
  });

  constructor(cacheLimit: number, settleTime = settleMilliseconds) {
    this.#cacheLimit = cacheLimit;
    this.#settleTime = settleTime;
  }

  attach(place: Place): void {
    this.#place = place;
  }

  get isBusy(): boolean {
    return this.#timer !== undefined;
  }

  /** What is at the top of the view. */
  get top(): Position {
    return this.#top;
  }

  /** How many retained entries belong to earlier sections. */
  get earlierCount(): number {
    return Math.max(0, this.#section - this.#first);
  }

  /**
   * Whether the top of the view, when it was last settled, is at or above the
   * start of the current section. Both rows count the same heights, so this
   * holds even where they are estimates.
   */
  get isAtOrAboveSection(): boolean {
    return (
      this.#rowOf(this.#top) <=
      this.#rowOf({ entry: this.#sectionStart, row: 0 })
    );
  }

  get #sectionStart(): number {
    return Math.max(this.#section, this.#first);
  }

  /**
   * Begin a new section after everything so far, except the unfinished entry.
   * Older pages are prepended to it from now on.
   */
  startSection(): void {
    this.#section =
      this.#entries.length - Number(this.#unfinished !== undefined);
  }

  get count(): number {
    return (
      this.#entries.length -
      this.#first -
      Number(this.#unfinished !== undefined)
    );
  }

  add(entry: Entry): void {
    const unfinished = this.#unfinished;
    if (unfinished !== undefined) this.#pop();
    this.#push(entry);
    if (unfinished !== undefined) this.#push(unfinished);
  }

  /** Insert older entries at the start of the current section. */
  prepend(entries: readonly Entry[]): void {
    if (entries.length === 0) return;
    const top = this.#readTop();
    const at = this.#sectionStart;
    const removed = this.#first;
    this.#reindex(removed, entries, at);
    // What is above the section stays where it is.
    if (top !== undefined)
      this.#restoreTop({
        entry: top.entry - removed + (top.entry >= at ? entries.length : 0),
        row: top.row,
      });
  }

  removeOldest(): Entry | undefined {
    if (this.count === 0) return undefined;
    const top = this.#readTop();
    const index = this.#first++;
    const entry = this.#entries[index];
    // Keep indexes stable during live appends and release the evicted text.
    this.#entries[index] = {};
    this.#cells[index] = -1;
    this.#isKnown[index] = true;
    this.#setHeight(index, 0);
    this.#cache.delete(index);
    this.#found = undefined;
    this.#apart = undefined;
    this.#settledFor = "";
    const removed = this.#first >= blockSize ? this.#first : 0;
    if (removed > 0) this.#reindex(removed, [], removed);
    if (top !== undefined)
      this.#restoreTop(
        top.entry > index
          ? { entry: top.entry - removed, row: top.row }
          : { entry: this.#first, row: 0 },
      );
    return entry;
  }

  #readTop(): Position | undefined {
    if (
      this.#place === undefined ||
      this.#place.scroll.isFollowingEnd ||
      this.#total === 0
    )
      return undefined;
    this.#settle();
    return this.#top;
  }

  #restoreTop(top: Position): void {
    const place = this.#place;
    if (place === undefined || top.entry >= this.#entries.length) return;
    this.#top = top;
    this.#topRow = this.#rowOf(top);
    const { scroll } = place;
    scroll.updateLayout(this.#total, scroll.viewportHeight, place.draw);
    scroll.scrollTo(this.#topRow, { disableFollow: true });
  }

  /**
   * Compact retired entries, and insert a page before the entry that was at
   * `at`, which is not before `removed`.
   */
  #reindex(removed: number, older: readonly Entry[], at: number): void {
    this.dispose();
    const start = at - removed;
    for (const values of [
      this.#entries,
      this.#cells,
      this.#heights,
      this.#isKnown,
    ])
      values.splice(0, removed);
    this.#entries.splice(start, 0, ...older);
    this.#cells.splice(
      start,
      0,
      ...older.map(({ text }) =>
        text === undefined ? -1 : visibleWidth(withoutTabs(text)),
      ),
    );
    this.#heights.splice(start, 0, ...older.map(() => 0));
    this.#isKnown.splice(start, 0, ...older.map(() => false));
    const cached = [...this.#cache];
    this.#cache.clear();
    for (const [index, rows] of cached)
      if (index >= removed)
        this.#cache.set(
          index - removed + (index >= at ? older.length : 0),
          rows,
        );
    // A page becomes the start of the section that it was inserted into.
    this.#section = Math.max(0, this.#section - removed);
    this.#first = 0;
    this.#found = undefined;
    this.#apart = undefined;
    this.#settledFor = "";
    this.#blocks.length = Math.ceil(this.#entries.length / blockSize);
    this.#blocks.fill(0);
    for (const [index, height] of this.#heights.entries()) {
      const block = Math.floor(index / blockSize);
      this.#blocks[block] = (this.#blocks[block] ?? 0) + height;
    }
    if (this.#width > 0)
      for (let index = start; index < start + older.length; index++)
        this.#estimate(index);
  }

  /** Show an entry after all others until the next call, or none. */
  setUnfinished(entry?: Entry): void {
    if (this.#unfinished !== undefined) this.#pop();
    this.#unfinished = entry;
    if (entry !== undefined) this.#push(entry);
  }

  #pop(): void {
    const index = this.#entries.length - 1;
    this.#setHeight(index, 0);
    this.#cache.delete(index);
    this.#apart = undefined;
    this.#found = undefined;
    for (const all of [
      this.#entries,
      this.#cells,
      this.#heights,
      this.#isKnown,
    ])
      all.pop();
    this.#blocks.length = Math.ceil(index / blockSize);
    this.#settledFor = "";
  }

  #push(entry: Entry): void {
    const index = this.#entries.length;
    this.#entries.push(entry);
    this.#cells.push(
      entry.text === undefined ? -1 : visibleWidth(withoutTabs(entry.text)),
    );
    this.#heights.push(0);
    this.#isKnown.push(false);
    if (index % blockSize === 0) this.#blocks.push(0);
    if (this.#width > 0) this.#estimate(index);
  }

  render(width: number): string[] {
    if (width !== this.#width) this.#changeWidth(width);
    return this.#rows;
  }

  invalidate(): void {
    // Finished rows do not depend on anything but the width.
  }

  /** Stop wrapping in the background. */
  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #changeWidth(width: number): void {
    const isFirst = this.#width === 0;
    this.#width = width;
    this.#cache.clear();
    this.#found = undefined;
    this.#blocks.fill(0);
    this.#heights.fill(0);
    this.#total = 0;
    for (let index = 0; index < this.#entries.length; index++)
      this.#estimate(index);
    // The entry at the top stays, with as much of it above the view as fits.
    const { entry } = this.#top;
    if (!isFirst && entry < this.#entries.length) {
      this.#wrap(entry);
      const last = Math.max(0, (this.#heights[entry] ?? 1) - 1);
      this.#top = { entry, row: Math.min(this.#top.row, last) };
    }
    clearTimeout(this.#timer);
    const start = Math.max(0, this.#entries.length - this.#cacheLimit);
    this.#timer = setTimeout(
      () => {
        this.#wrapBatch(start, this.#entries.length);
      },
      isFirst ? 0 : this.#settleTime,
    );
  }

  /** Wrap the newest entries, oldest first, a few at a time. */
  #wrapBatch(from: number, to: number): void {
    // An unfinished entry may have gone since.
    const end = Math.min(to, this.#entries.length);
    const started = performance.now();
    const total = this.#total;
    let index = from;
    while (index < end && performance.now() - started < batchMilliseconds)
      this.#wrap(index++);
    if (this.#total !== total) this.#place?.draw();
    this.#timer =
      index >= end
        ? undefined
        : setTimeout(() => {
            this.#wrapBatch(index, end);
          }, 0);
  }

  #estimate(index: number): void {
    const cells = this.#cells[index] ?? 0;
    // One that fits takes exactly one row, or none if it has no text.
    this.#isKnown[index] = cells <= this.#width;
    this.#setHeight(
      index,
      cells < 0 ? 0 : Math.max(1, Math.ceil(cells / this.#width)),
    );
  }

  #setHeight(index: number, height: number): void {
    const change = height - (this.#heights[index] ?? 0);
    if (change === 0) return;
    const block = Math.floor(index / blockSize);
    this.#heights[index] = height;
    this.#blocks[block] = (this.#blocks[block] ?? 0) + change;
    this.#total += change;
    this.#found = undefined;
  }

  /** The rows of an entry. This also makes its height right. */
  #wrap(index: number): string[] {
    let rows = this.#cache.get(index);
    if (rows === undefined) {
      rows = wrapEntry(this.#entries[index] as Entry, this.#width);
      this.#isKnown[index] = true;
      this.#setHeight(index, rows.length);
    } else this.#cache.delete(index);
    this.#cache.set(index, rows);
    if (this.#cache.size > this.#cacheLimit)
      for (const oldest of this.#cache.keys()) {
        this.#cache.delete(oldest);
        break;
      }
    return rows;
  }

  /** The right height of an entry. */
  #height(index: number): number {
    if (this.#isKnown[index] !== true) this.#wrap(index);
    return this.#heights[index] ?? 0;
  }

  #rowOf({ entry, row }: Position): number {
    const block = Math.floor(entry / blockSize);
    let at = row;
    for (let index = 0; index < block; index++) at += this.#blocks[index] ?? 0;
    for (let index = block * blockSize; index < entry; index++)
      at += this.#heights[index] ?? 0;
    return at;
  }

  /** The opposite. Uses estimates where nothing better is known. */
  #positionOf(at: number): Position {
    let row = at;
    let block = 0;
    for (; row >= (this.#blocks[block] ?? Infinity); block++)
      row -= this.#blocks[block] ?? 0;
    let entry = block * blockSize;
    for (; row >= (this.#heights[entry] ?? Infinity); entry++)
      row -= this.#heights[entry] ?? 0;
    // Past the end, where only entries without rows may follow.
    const last = this.#entries.length - 1;
    return entry > last ? { entry: last, row: 0 } : { entry, row };
  }

  /** Go some rows up or down, by right heights all the way. */
  #walk({ entry, row }: Position, by: number): Position {
    const last = this.#entries.length - 1;
    let at = row + by;
    while (at < 0 && entry > this.#first) at += this.#height(--entry);
    while (entry < last && at >= this.#height(entry))
      at -= this.#height(entry++);
    return { entry, row: Math.max(0, at) };
  }

  /**
   * Make sure that what is about to be shown has its right height, and keep the
   * view where it belongs. Returns the number of rows.
   */
  #settle(): number {
    const now = this.#state();
    if (now !== this.#settledFor) {
      this.#settleView();
      this.#settledFor = this.#state();
      // When only the position changes, Pi TUI shows all else as it was. But
      // others may say whether this is at the end.
      const isFollowing = this.#place?.scroll.isFollowingEnd;
      if (isFollowing !== this.#wasFollowing) this.#place?.draw();
      this.#wasFollowing = isFollowing;
      this.onViewportSettled?.();
    }
    return this.#total;
  }

  /** All that the view depends on. The length is read often, so compare it. */
  #state(): string {
    const { scroll, rows } = this.#place ?? {};
    return [
      this.#entries.length,
      this.#width,
      this.#total,
      rows?.(),
      scroll?.scrollTop,
      scroll?.viewportHeight,
      scroll?.isFollowingEnd,
    ].join(" ");
  }

  #settleView(): void {
    const place = this.#place;
    const count = this.#entries.length;
    if (place === undefined || count === 0) return;
    if (this.#top.entry >= count) this.#top = { entry: count - 1, row: 0 };
    const { scroll } = place;
    // After a resize, ScrollView does not know its new height yet.
    const rows = Math.max(place.rows(), scroll.viewportHeight);
    // ScrollView stops at the first and the last row, so the number of rows
    // must be right before anybody gets there.
    const ahead = Math.max(2 * rows, 60);
    if (scroll.isFollowingEnd) {
      this.#measureAbove(count, rows + ahead);
      const top = Math.max(0, this.#total - scroll.viewportHeight);
      this.#top = this.#positionOf(top);
      this.#topRow = this.#rowOf(this.#top);
      return;
    }
    const by = scroll.scrollTop - this.#topRow;
    // After a short way the rows must be exactly the next ones. After a long
    // one nobody can tell, and walking would wrap everything in between.
    this.#top =
      scroll.scrollTop === 0
        ? { entry: this.#first, row: 0 }
        : Math.abs(by) <= 4 * rows
          ? this.#walk(this.#top, by)
          : this.#positionOf(Math.max(0, scroll.scrollTop));
    let filled = -this.#top.row;
    for (
      let entry = this.#top.entry;
      filled < rows + ahead && entry < count;
      entry++
    )
      filled += this.#height(entry);
    this.#measureAbove(this.#top.entry, ahead);
    this.#topRow = this.#rowOf(this.#top);
    if (this.#topRow !== scroll.scrollTop) {
      // Heights above have changed. ScrollView may still have an old height of
      // its own and stop too early, so tell it 0 until it gets the right one.
      scroll.updateLayout(this.#total, 0, place.draw);
      scroll.scrollTo(this.#topRow);
    }
  }

  /** Get the heights right for some rows before an entry. */
  #measureAbove(end: number, rows: number): void {
    let filled = 0;
    for (let entry = end - 1; filled < rows && entry >= this.#first; entry--)
      filled += this.#height(entry);
  }

  #rowAt(at: number): string | undefined {
    if (at < 0 || at >= this.#total) return undefined;
    let position = this.#found?.position;
    if (position === undefined || this.#found?.at !== at - 1)
      position = this.#positionOf(at);
    else {
      let { entry, row } = position;
      for (row++; row >= (this.#heights[entry] ?? Infinity); entry++) row = 0;
      position = { entry, row };
    }
    const { entry, row } = position;
    this.#found = { at, position };
    if (this.#isKnown[entry] === true) return this.#wrap(entry)[row] ?? "";
    // Searching reads every row. That must not change any height, so an entry
    // with an estimated one is wrapped apart, once for all of its rows.
    if (this.#apart?.entry !== entry || this.#apart.width !== this.#width)
      this.#apart = {
        entry,
        width: this.#width,
        rows: wrapEntry(this.#entries[entry] as Entry, this.#width),
      };
    return this.#apart.rows[row] ?? "";
  }
}
