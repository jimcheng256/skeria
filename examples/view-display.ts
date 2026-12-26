import type { Snapshot } from "./view-state.ts";

type Freshness = "Initializing" | "Current" | "Stale" | "Unavailable";
interface Clock {
  schedule(ms: number, callback: () => void): () => void;
}
const timers: Clock = {
  schedule(ms, callback) {
    const timer = setTimeout(callback, ms);
    return () => {
      clearTimeout(timer);
    };
  },
};

// A single replaceable frame and a separate confirmation deadline. Incoming
// broadcasts may change the display but cannot vouch for their own age.
export class ViewDisplay {
  readonly #clock: Clock;
  readonly #draw: (frame: Snapshot) => void;
  readonly #report: (status: Freshness) => void;
  #status: Freshness | undefined;
  #frame: Snapshot | undefined;
  #cancelDraw: (() => void) | undefined;
  #cancelExpiry: (() => void) | undefined;

  constructor(
    draw: (frame: Snapshot) => void,
    report: (status: Freshness) => void,
    clock: Clock = timers,
  ) {
    this.#draw = draw;
    this.#report = report;
    this.#clock = clock;
  }

  #change(status: Freshness) {
    if (this.#status === status) return;
    this.#status = status;
    this.#report(status);
  }

  reset(status: "Initializing" | "Unavailable") {
    this.#cancelDraw?.();
    this.#cancelDraw = undefined;
    this.#cancelExpiry?.();
    this.#cancelExpiry = undefined;
    this.#frame = undefined;
    this.#change(status);
  }

  update(frame: Snapshot) {
    this.#frame = frame;
    this.#cancelDraw ??= this.#clock.schedule(50, () => {
      this.#cancelDraw = undefined;
      const latest = this.#frame;
      this.#frame = undefined;
      if (latest) this.#draw(latest);
    });
  }

  confirm(validFor: number) {
    this.#cancelExpiry?.();
    this.#change("Current");
    this.#cancelExpiry = this.#clock.schedule(validFor, () => {
      this.#cancelExpiry = undefined;
      this.#change("Stale");
    });
  }
}
