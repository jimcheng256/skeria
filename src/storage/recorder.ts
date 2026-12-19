import type { Clock } from "../clock.ts";
import { eventCost, type MemoryJournal } from "../session/journal.ts";
import type { HistoryItem, HistoryWriter } from "./store.ts";

/** How long to wait before trying again after a failure. */
export const retryMilliseconds = 5_000;
/** How long a write may take before recording counts as degraded. */
export const stallMilliseconds = 5_000;
/** How long closing may wait for storage. */
export const closeMilliseconds = 5_000;

/**
 * Roughly how much is written at once, measured as memory. Encoding a batch
 * holds up everything else, so this keeps the pauses short.
 */
const batchBytes = 64 * 1024;

export interface RecordingHealth {
  readonly state: "recording" | "degraded";
  /** Why it is degraded. */
  readonly reason?: string;
  /** How many events this session has lost for good. */
  readonly lost: number;
}

export interface RecorderOptions {
  readonly journal: MemoryJournal;
  readonly writer: HistoryWriter;
  readonly clock: Clock;
  readonly health: (health: RecordingHealth) => void;
  /** Some events were written. `bytes` is what they cost in memory. */
  readonly progress: (bytes: number) => void;
}

/**
 * Copies the in-memory history to storage in the background. It needs no queue
 * of its own: the journal holds what is not written yet. When storage fails,
 * play goes on, and events are lost only if they leave the journal before
 * storage works again. A gap is then written in their place.
 */
export class Recorder {
  readonly #options: RecorderOptions;
  #written = 0;
  #health: RecordingHealth = { state: "recording", lost: 0 };
  #running: Promise<void> | undefined;
  #cancelRetry: (() => void) | undefined;
  #closing = false;

  constructor(options: RecorderOptions) {
    this.#options = options;
  }

  /**
   * Everything up to this number was handed to the operating system, or is
   * marked there as lost. It survives a crash of the kernel but perhaps not a
   * power failure.
   */
  get written(): number {
    return this.#written;
  }

  get health(): RecordingHealth {
    return this.#health;
  }

  /** The journal has something new. Never waits and never throws. */
  wake(): void {
    if (this.#closing || this.#cancelRetry !== undefined) return;
    if (this.#written < this.#options.journal.latest)
      this.#running ??= this.#run();
  }

  /**
   * Try once more to write what remains, then stop. Returns whether everything
   * was written. Gives up if storage does not respond.
   */
  async close(): Promise<boolean> {
    this.#closing = true;
    this.#cancelRetry?.();
    this.#cancelRetry = undefined;
    const { clock, journal, writer } = this.#options;
    const finish = async () => {
      await this.#running;
      await this.#run();
      await writer.close();
    };
    const late = Promise.withResolvers<undefined>();
    const cancel = clock.schedule(closeMilliseconds, () => {
      late.resolve(undefined);
    });
    await Promise.race([finish().catch(() => undefined), late.promise]);
    cancel();
    return this.#written === journal.latest;
  }

  async #run(): Promise<void> {
    const { clock, journal, writer } = this.#options;
    try {
      while (this.#written < journal.latest) {
        const { items, through, lost, bytes } = this.#batch();
        const cancelStall = clock.schedule(stallMilliseconds, () => {
          this.#degrade("storage is not responding");
        });
        try {
          await writer.append(items);
        } finally {
          cancelStall();
        }
        this.#written = through;
        this.#options.progress(bytes);
        if (this.#health.state === "degraded" || lost > 0)
          this.#setHealth({
            state: "recording",
            lost: this.#health.lost + lost,
          });
      }
    } catch (error) {
      this.#degrade(error instanceof Error ? error.message : String(error));
      if (!this.#closing)
        this.#cancelRetry = clock.schedule(retryMilliseconds, () => {
          this.#cancelRetry = undefined;
          this.wake();
        });
    } finally {
      this.#running = undefined;
    }
  }

  #batch() {
    const items: HistoryItem[] = [];
    let through = this.#written;
    let lost = 0;
    let bytes = 0;
    for (const item of this.#options.journal.replay(this.#written)) {
      if (item.type === "event") {
        items.push(item);
        through = item.event.seq;
        bytes += eventCost(item.event);
      } else {
        items.push({ ...item, reason: "not-recorded" });
        through = item.to;
        lost += item.to - item.from + 1;
      }
      if (bytes >= batchBytes) break;
    }
    return { items, through, lost, bytes };
  }

  #degrade(reason: string): void {
    const { state, reason: current, lost } = this.#health;
    if (state === "degraded" && current === reason) return;
    this.#setHealth({ state: "degraded", reason, lost });
  }

  #setHealth(health: RecordingHealth): void {
    this.#health = health;
    this.#options.health(health);
  }
}
