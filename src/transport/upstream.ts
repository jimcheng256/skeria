import type { Clock } from "../clock.ts";

export interface ByteStreams {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
}

/** One connection attempt, and the connection it becomes. */
export interface Dial {
  readonly opened: Promise<ByteStreams>;
  /** Settles once every resource is released, whether or not it opened. */
  readonly closed: Promise<void>;
  /** Cancel the attempt or drop the connection, releasing blocked writes. */
  close(): void;
}

export type Dialer = (host: string, port: number) => Dial;

export type CloseCause =
  | { readonly kind: "requested" }
  | { readonly kind: "cancelled" }
  /** The server ended the stream. A reset cannot always be told apart. */
  | { readonly kind: "remote" }
  | { readonly kind: "connect-failed"; readonly message: string }
  | { readonly kind: "connect-timeout" }
  /** The server stopped reading and the write queue filled. */
  | { readonly kind: "write-overflow" }
  | { readonly kind: "error"; readonly message: string };

/** The cause in words, to follow "disconnected: ". */
export function closeReason(cause: CloseCause): string {
  switch (cause.kind) {
    case "requested":
    case "cancelled":
      return "as requested";
    case "remote":
      return "closed by the server";
    case "connect-failed":
      return `could not connect: ${cause.message}`;
    case "connect-timeout":
      return "could not connect in time";
    case "write-overflow":
      return "the server stopped reading";
    case "error":
      return cause.message;
  }
}

export type UpstreamState =
  | { readonly name: "idle" }
  | { readonly name: "connecting" }
  | { readonly name: "connected" }
  | { readonly name: "closing" }
  | { readonly name: "closed"; readonly cause: CloseCause };

/**
 * What became of a write:
 * - `written`: the system accepted every byte. The server may not have.
 * - `discarded`: no byte was handed to the system.
 * - `uncertain`: the connection ended partway through.
 */
export type WriteOutcome = "written" | "discarded" | "uncertain";

/** Callbacks run synchronously, in the order things happened. */
export interface UpstreamObserver {
  state(state: UpstreamState, generation: number): void;
  /**
   * The next read starts only when this has finished, so a promise holds the
   * server back.
   */
  data(bytes: Uint8Array, generation: number): undefined | Promise<void>;
}

export interface UpstreamOptions {
  readonly dial: Dialer;
  readonly clock: Clock;
  readonly observer: UpstreamObserver;
  readonly connectMilliseconds?: number;
  readonly closeMilliseconds?: number;
  readonly maximumQueuedBytes?: number;
}

interface PendingWrite {
  readonly bytes: Uint8Array;
  readonly settle: (outcome: WriteOutcome) => void;
  /** Asked again just before sending. */
  readonly isAllowed: () => boolean;
}

/**
 * Everything belonging to one generation. Writes wait here rather than in
 * Upstream, so nothing queued for one connection can reach the next.
 */
interface Link {
  readonly dial: Dial;
  readonly generation: number;
  readonly queue: PendingWrite[];
  writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  inFlight: PendingWrite | undefined;
  /** Bytes waiting, including those in flight. */
  queuedBytes: number;
  pumping: boolean;
  cancelTimer: () => void;
  ended: boolean;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The single upstream connection. It never reconnects by itself: call
 * connect() again once the state is `closed`.
 */
export class Upstream {
  #state: UpstreamState = { name: "idle" };
  #generation = 0;
  #link: Link | undefined;
  readonly #dial: Dialer;
  readonly #clock: Clock;
  readonly #observer: UpstreamObserver;
  readonly #connectMilliseconds: number;
  readonly #closeMilliseconds: number;
  readonly #maximumQueuedBytes: number;

  constructor(options: UpstreamOptions) {
    this.#dial = options.dial;
    this.#clock = options.clock;
    this.#observer = options.observer;
    this.#connectMilliseconds = options.connectMilliseconds ?? 10_000;
    this.#closeMilliseconds = options.closeMilliseconds ?? 2_000;
    this.#maximumQueuedBytes = options.maximumQueuedBytes ?? 64 * 1024;
  }

  get state(): UpstreamState {
    return this.#state;
  }

  /** The latest generation, starting at 1 with the first connect(). */
  get generation(): number {
    return this.#generation;
  }

  /** Start connecting and return the new generation. */
  connect(host: string, port: number): number {
    if (this.#state.name !== "idle" && this.#state.name !== "closed")
      throw new Error(`cannot connect while ${this.#state.name}`);
    const link: Link = {
      dial: this.#dial(host, port),
      generation: ++this.#generation,
      queue: [],
      writer: undefined,
      inFlight: undefined,
      queuedBytes: 0,
      pumping: false,
      cancelTimer: () => undefined,
      ended: false,
    };
    this.#link = link;
    link.cancelTimer = this.#clock.schedule(this.#connectMilliseconds, () => {
      this.#end(link, { kind: "connect-timeout" });
    });
    this.#enter({ name: "connecting" });
    void this.#run(link);
    return link.generation;
  }

  /** Bytes that are waiting to be sent, including those being sent now. */
  get queuedBytes(): number {
    return this.#link?.queuedBytes ?? 0;
  }

  /**
   * Queue bytes for one generation. They are discarded unless that generation
   * is connected now, or if `isAllowed` is false when their turn comes. Filling
   * the queue closes the connection.
   */
  write(
    generation: number,
    bytes: Uint8Array,
    isAllowed: () => boolean = () => true,
  ): Promise<WriteOutcome> {
    const link = this.#link;
    if (
      link === undefined ||
      link.generation !== generation ||
      this.#state.name !== "connected"
    )
      return Promise.resolve("discarded");
    if (bytes.length === 0) return Promise.resolve("written");
    if (link.queuedBytes + bytes.length > this.#maximumQueuedBytes) {
      this.#end(link, { kind: "write-overflow" });
      return Promise.resolve("discarded");
    }
    const { promise, resolve } = Promise.withResolvers<WriteOutcome>();
    // Copy, because the caller may reuse its buffer before this is sent.
    link.queue.push({ bytes: bytes.slice(), settle: resolve, isAllowed });
    link.queuedBytes += bytes.length;
    void this.#pump(link);
    return promise;
  }

  /**
   * Cancel a pending attempt at once. Otherwise send what is queued, tell the
   * server there is no more, and wait for it to finish or for the deadline.
   */
  close(): void {
    const link = this.#link;
    if (link === undefined) return;
    if (this.#state.name === "connecting") {
      this.#end(link, { kind: "cancelled" });
    } else if (this.#state.name === "connected") {
      link.cancelTimer = this.#clock.schedule(this.#closeMilliseconds, () => {
        this.#end(link, { kind: "requested" });
      });
      this.#enter({ name: "closing" });
      void this.#pump(link);
    }
  }

  #enter(state: UpstreamState): void {
    this.#state = state;
    this.#observer.state(state, this.#generation);
  }

  async #run(link: Link): Promise<void> {
    let streams: ByteStreams;
    try {
      streams = await link.dial.opened;
    } catch (error) {
      this.#end(link, { kind: "connect-failed", message: describe(error) });
      return;
    }
    if (link.ended) return;
    link.cancelTimer();
    link.writer = streams.writable.getWriter();
    try {
      this.#enter({ name: "connected" });
      const reader = streams.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        // close() can end the link during the read.
        if (this.#hasEnded(link)) return;
        if (done) break;
        const pause = this.#observer.data(value, link.generation);
        if (pause === undefined) continue;
        await pause;
        if (this.#hasEnded(link)) return;
      }
      this.#end(link, {
        kind: this.#state.name === "closing" ? "requested" : "remote",
      });
    } catch (error) {
      this.#end(link, { kind: "error", message: describe(error) });
    }
  }

  #hasEnded(link: Link): boolean {
    return link.ended;
  }

  /** Send queued writes one at a time. Only one pump runs for each link. */
  async #pump(link: Link): Promise<void> {
    const { writer } = link;
    if (link.pumping || writer === undefined) return;
    link.pumping = true;
    try {
      for (;;) {
        const next = link.queue.shift();
        if (next === undefined) break;
        if (!next.isAllowed()) {
          link.queuedBytes -= next.bytes.length;
          next.settle("discarded");
          continue;
        }
        link.inFlight = next;
        await writer.write(next.bytes);
        if (this.#hasEnded(link)) return;
        link.inFlight = undefined;
        link.queuedBytes -= next.bytes.length;
        next.settle("written");
      }
      if (this.#state.name === "closing") await writer.close();
    } catch (error) {
      this.#end(link, { kind: "error", message: describe(error) });
    } finally {
      link.pumping = false;
    }
  }

  /** Finish a link. The first cause wins and later calls do nothing. */
  #end(link: Link, cause: CloseCause): void {
    if (link.ended) return;
    link.ended = true;
    link.cancelTimer();
    link.inFlight?.settle("uncertain");
    for (const write of link.queue) write.settle("discarded");
    link.queue.length = 0;
    link.dial.close();
    if (this.#state.name !== "closing") this.#enter({ name: "closing" });
    const finish = () => {
      this.#link = undefined;
      this.#enter({ name: "closed", cause });
    };
    link.dial.closed.then(finish, finish);
  }
}
