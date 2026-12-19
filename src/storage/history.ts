import type { Clock } from "../clock.ts";
import type { SessionEvent } from "../session/event.ts";
import { MemoryJournal } from "../session/journal.ts";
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

  constructor(options: HistoryOptions) {
    const { store, session, clock, health, memoryBytes } = options;
    this.#store = store;
    this.#session = session.id;
    this.#journal = new MemoryJournal(memoryBytes);
    this.#recorder = new Recorder({
      journal: this.#journal,
      writer: store.create(session),
      clock,
      health,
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
    this.#recorder.wake();
  }

  /**
   * Read events after a cursor, up to the newest at the time of the call. It
   * reads from memory what it can and the rest from storage, at the reader's
   * own pace.
   */
  replay(after: number): AsyncGenerator<HistoryItem> {
    const { latest } = this.#journal;
    if (!Number.isSafeInteger(after) || after < 0 || after > latest)
      throw new RangeError(`no position ${after}; the latest is ${latest}`);
    return this.#read(after + 1, latest);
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
    return this.#recorder.close();
  }
}
