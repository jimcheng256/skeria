import { dialTcp } from "../../src/runtime/tcp.ts";
import {
  Upstream,
  type Dialer,
  type UpstreamOptions,
} from "../../src/transport/upstream.ts";
import { ManualClock } from "./manual-clock.ts";
import { within } from "./suite.ts";

/** An Upstream whose events are recorded and can be awaited. */
export class Recorder {
  readonly clock = new ManualClock();
  readonly upstream: Upstream;
  /** Such as "1 connected" or "2 closed remote". */
  readonly states: string[] = [];
  readonly received = new Map<number, number[]>();
  #changed = Promise.withResolvers<undefined>();

  constructor(options: Partial<UpstreamOptions> & { dial?: Dialer } = {}) {
    this.upstream = new Upstream({
      dial: dialTcp,
      clock: this.clock,
      observer: {
        state: (state, generation) => {
          const cause = state.name === "closed" ? ` ${state.cause.kind}` : "";
          this.states.push(`${generation} ${state.name}${cause}`);
          this.#notify();
        },
        data: (bytes, generation) => {
          const all = this.received.get(generation) ?? [];
          for (const byte of bytes) all.push(byte);
          this.received.set(generation, all);
          this.#notify();
          return undefined;
        },
      },
      ...options,
    });
  }

  #notify(): void {
    this.#changed.resolve(undefined);
    this.#changed = Promise.withResolvers<undefined>();
  }

  async until(condition: () => boolean, what: string): Promise<void> {
    while (!condition()) await within(this.#changed.promise, what);
  }

  async state(name: string): Promise<void> {
    await this.until(
      () => this.states.at(-1)?.startsWith(name) ?? false,
      `state ${name}, after ${this.states.join(", ")}`,
    );
  }

  async bytes(generation: number, length: number): Promise<void> {
    await this.until(
      () => (this.received.get(generation)?.length ?? 0) >= length,
      `${length} bytes`,
    );
  }
}
