import type { Clock } from "../clock.ts";
import type { SessionEvent } from "../session/event.ts";
import {
  eventCost,
  historyMemoryBytes,
  MemoryJournal,
} from "../session/journal.ts";
import { Recorder, type RecordingHealth } from "./recorder.ts";
import type { HistoryItem, HistoryStore, SessionInfo } from "./store.ts";

export interface HistoryOptions {
  readonly store: HistoryStore;
  readonly session: SessionInfo;
  readonly clock: Clock;
  readonly health: (health: RecordingHealth) => void;
  readonly memoryBytes?: number;
}

/** The history of the running session, in memory and in storage. */
export class History {
  readonly #store: HistoryStore;
  readonly #session: string;
  readonly #journal: MemoryJournal;
  readonly #recorder: Recorder;
  readonly #memoryBytes: number;
  /** Roughly the memory taken by events that are not written yet. */
  #unwritten = 0;
  /** Settles when some are written, or when there is no point in waiting. */
  #progress = Promise.withResolvers<undefined>();
  #closing = false;

  constructor(options: HistoryOptions) {
    const { store, session, clock, health } = options;
    const { memoryBytes = historyMemoryBytes } = options;
    this.#memoryBytes = memoryBytes;
    this.#store = store;
    this.#session = session.id;
    this.#journal = new MemoryJournal(memoryBytes);
    this.#recorder = new Recorder({
      journal: this.#journal,
      writer: store.create(session),
      clock,
      health: (changed) => {
        health(changed);
        this.#notifyProgress();
      },
      progress: (bytes) => {
        const isDone = this.#recorder.written === this.#journal.latest;
        this.#unwritten = isDone ? 0 : Math.max(0, this.#unwritten - bytes);
        this.#notifyProgress();
      },
    });
  }

  get latest(): number {
    return this.#journal.latest;
  }

  /** See `Recorder.written`. */
  get written(): number {
    return this.#recorder.written;
  }

  get health(): RecordingHealth {
    return this.#recorder.health;
  }

  /** Never waits for storage. */
  record(event: SessionEvent): void {
    this.#journal.append(event);
    this.#unwritten += eventCost(event);
    this.#recorder.wake();
  }

  /**
   * A burst of output can fill memory faster than storage takes it. This gives
   * a promise to wait for if more output now could push out events that are not
   * written yet. It never waits for storage that is failing.
   */
  room(): Promise<void> | undefined {
    return this.#isCrowded() ? this.#waitForRoom() : undefined;
  }

  #isCrowded(): boolean {
    return (
      this.#unwritten > this.#memoryBytes / 2 &&
      this.health.state === "recording" &&
      !this.#closing
    );
  }

  async #waitForRoom(): Promise<void> {
    while (this.#isCrowded()) await this.#progress.promise;
  }

  #notifyProgress(): void {
    const { resolve } = this.#progress;
    this.#progress = Promise.withResolvers<undefined>();
    resolve(undefined);
  }

  /**
   * Read events after a cursor, through the given sequence (inclusive). It
   * reads from memory what it can and the rest from storage, at the reader's
   * own pace.
   */
  replay(after: number, through = this.latest): AsyncGenerator<HistoryItem> {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.latest)
      throw new RangeError(
        `no position ${after}; the latest is ${this.latest}`,
      );
    if (
      !Number.isSafeInteger(through) ||
      through < after ||
      through > this.latest
    )
      throw new RangeError(`no end position ${through} after ${after}`);
    return this.#read(after + 1, through);
  }

  async *#read(from: number, through: number): AsyncGenerator<HistoryItem> {
    let next = from;
    while (next <= through) {
      // Memory may move on whenever the reader pauses, so look each time.
      const event = this.#journal.get(next);
      if (event !== undefined) {
        yield { type: "event", event };
        next++;
        continue;
      }
      const to = Math.min(this.#journal.earliest - 1, through);
      const stored = Math.min(to, this.written);
      if (next <= stored)
        yield* this.#store.read(this.#session, next - 1, stored);
      else yield { type: "gap", from: next, to, reason: "not-recorded" };
      next = (next <= stored ? stored : to) + 1;
    }
  }

  /** Write what remains and stop. Returns whether everything was written. */
  close(): Promise<boolean> {
    this.#closing = true;
    this.#notifyProgress();
    return this.#recorder.close();
  }
}
