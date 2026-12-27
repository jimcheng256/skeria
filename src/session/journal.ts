import type { SessionEvent } from "./event.ts";

export type ReplayItem =
  | { readonly type: "event"; readonly event: SessionEvent }
  /** These events are no longer kept. Both ends are included. */
  | { readonly type: "gap"; readonly from: number; readonly to: number };

/**
 * How much history to keep in memory, approximately. This is the one place that
 * sets the limit until it becomes configurable.
 */
export const historyMemoryBytes = 4 * 1024 * 1024;

/** Rough memory cost of an event beyond its text. */
const overheadBytes = 256;
/** The same for one styled range or escape sequence in a line. */
const markBytes = 200;

export function eventCost(event: SessionEvent): number {
  const text =
    event.kind === "diagnostic"
      ? event.message
      : "text" in event
        ? (event.text ?? "")
        : event.kind === "gmcp"
          ? event.package + (event.data ?? "")
          : "";
  const marks =
    event.kind === "line"
      ? (event.spans?.length ?? 0) + (event.controls?.length ?? 0)
      : 0;
  const topicLength =
    event.kind === "message" || event.kind === "annotation"
      ? event.topic.length
      : 0;
  const data =
    event.kind === "annotation" || event.kind === "call-ended"
      ? event.data
      : event.kind === "call"
        ? event.arguments
        : "status" in event
          ? event.status
          : event.kind === "activity-ended"
            ? [event.title, event.summary, event.reason, event.data]
            : undefined;
  const dataLength = data === undefined ? 0 : JSON.stringify(data).length;
  return (
    overheadBytes +
    2 * (text.length + topicLength + dataLength) +
    marks * markBytes
  );
}

/**
 * Recent events, dropping the oldest to stay within an approximate memory
 * limit. The newest event is always kept. Reading never changes anything, and
 * this module has no way to reach the connection.
 */
export class MemoryJournal {
  readonly #maximumBytes: number;
  #events: (SessionEvent | undefined)[] = [];
  /** Index of the oldest kept event. Earlier slots are empty. */
  #head = 0;
  #bytes = 0;
  #latest = 0;

  constructor(maximumBytes = historyMemoryBytes) {
    this.#maximumBytes = maximumBytes;
  }

  /** The newest sequence number, or 0 before the first event. */
  get latest(): number {
    return this.#latest;
  }

  /** The oldest sequence number still kept, or 1 before the first event. */
  get earliest(): number {
    return this.#latest - (this.#events.length - this.#head) + 1;
  }

  /** The event with this number, if it is still kept. */
  get(seq: number): SessionEvent | undefined {
    // The slots of dropped events are empty.
    return this.#events[this.#head + seq - this.earliest];
  }

  append(event: SessionEvent): void {
    if (event.seq !== this.#latest + 1)
      throw new Error(`expected event ${this.#latest + 1}, got ${event.seq}`);
    this.#events.push(event);
    this.#latest = event.seq;
    this.#bytes += eventCost(event);
    while (
      this.#bytes > this.#maximumBytes &&
      this.#head < this.#events.length - 1
    ) {
      const oldest = this.#events[this.#head];
      if (oldest !== undefined) this.#bytes -= eventCost(oldest);
      this.#events[this.#head] = undefined;
      this.#head++;
    }
    // Reclaim the empty slots once they are most of the array.
    if (this.#head > 1_024 && this.#head * 2 > this.#events.length) {
      this.#events = this.#events.slice(this.#head);
      this.#head = 0;
    }
  }

  /**
   * Read events after a cursor, up to the newest at the time of the call. Events
   * dropped before they are reached, even during the replay, appear as a gap.
   */
  replay(after: number, through = this.#latest): Generator<ReplayItem> {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.#latest)
      throw new RangeError(
        `no position ${after}; the latest is ${this.#latest}`,
      );
    return this.#read(after + 1, Math.min(through, this.#latest));
  }

  *#read(from: number, through: number): Generator<ReplayItem> {
    let next = from;
    while (next <= through) {
      if (next < this.earliest) {
        const to = Math.min(this.earliest - 1, through);
        yield { type: "gap", from: next, to };
        next = to + 1;
        continue;
      }
      const event = this.get(next);
      if (event === undefined) throw new Error(`event ${next} is missing`);
      yield { type: "event", event };
      next++;
    }
  }
}
