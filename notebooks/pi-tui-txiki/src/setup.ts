/*
 * What Pi TUI takes from Node without importing it. This must load before any
 * of Pi TUI, which uses some of it while it loads. In Node it does nothing.
 */
import { Segmenter } from "./segmenter.ts";

const scope = globalThis as unknown as Record<string, unknown>;

/**
 * What to do with an error that nobody caught. txiki.js ends the program at
 * once for one in a timer or a microtask, without any event, and that would
 * leave the terminal unusable. So both run inside of this.
 */
let fail: ((error: unknown) => void) | undefined;
export function onUncaught(handler: (error: unknown) => void): void {
  fail = handler;
}
const guard = (run: () => void) => () => {
  try {
    run();
  } catch (error) {
    if (fail === undefined) throw error;
    fail(error);
  }
};

if (scope["Intl"] === undefined) scope["Intl"] = { Segmenter };

if (scope["process"] === undefined) {
  const { env } = (scope["tjs"] ?? {}) as { env?: object };
  const microtask = queueMicrotask;
  scope["queueMicrotask"] = (run: () => void) => {
    microtask(guard(run));
  };
  addEventListener("unhandledrejection", (event) => {
    if (fail === undefined) return;
    event.preventDefault();
    fail((event as unknown as { reason: unknown }).reason);
  });
  // Its input is always text here.
  scope["Buffer"] = { isBuffer: () => false };
  scope["process"] = {
    env: env ?? {},
    platform: "darwin",
    // Pi TUI listens for "exit" and SIGTSTP. Our terminal has to do that work.
    on: () => undefined,
    off: () => undefined,
    nextTick: (run: () => void) => {
      queueMicrotask(run);
    },
  };
}

/** A timer like Node's. Pi TUI calls unref(), which a number does not have. */
class Timer {
  readonly id: number;

  constructor(id: number) {
    this.id = id;
  }

  /** The program leaves by itself, so it need not wait for timers anyway. */
  unref(): this {
    return this;
  }
}

if (typeof setTimeout(() => undefined, 0) === "number") {
  type Start = (run: () => void, delay?: number) => number;
  for (const name of ["setTimeout", "setInterval"]) {
    const start = scope[name] as Start;
    scope[name] = (run: () => void, delay?: number) =>
      new Timer(start(guard(run), delay));
  }
  for (const name of ["clearTimeout", "clearInterval"]) {
    const clear = scope[name] as (id: unknown) => void;
    scope[name] = (timer: unknown) => {
      clear(timer instanceof Timer ? timer.id : timer);
    };
  }
}
