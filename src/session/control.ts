import type { Clock } from "../clock.ts";
import type { ClientOrigin, EventBody } from "./event.ts";

/** Why a holder lost control without giving it up. */
export type LossReason = "takeover" | "connection-ended" | "lease-expired";

export interface Loss {
  readonly reason: LossReason;
  /** Who took it. */
  readonly by?: ClientOrigin;
  /** The control event that tells of it. The end of a connection has none. */
  readonly seq?: number;
}

/** Whoever may hold control. Each client has one of these. */
export interface Holder {
  /** Must not call back into the session. */
  readonly challenge?: (grant: number, nonce: number) => void;
  readonly lost: (grant: number, loss: Loss) => void;
  readonly origin?: () => ClientOrigin;
}

/** The right to send commands on the current connection. */
export interface Grant {
  /** Never reused within a session, so an old grant cannot pass for a new one. */
  readonly number: number;
  readonly holder: Holder;
  /** Commands that are still queued under this grant must not be sent. */
  readonly isTaken: boolean;
}

/**
 * Decides who may send commands. One holder at a time has control, and anyone
 * may take it without the holder's cooperation.
 */
export class Control {
  readonly #clock: Clock;
  #timer: (() => void) | undefined;
  #deadline: number | undefined;
  #challenge: number | undefined;
  #nonce = 0;
  #now() {
    return this.#clock.now ?? Date.now();
  }
  #clear() {
    this.#timer?.();
    this.#timer = undefined;
    this.#deadline = undefined;
    this.#challenge = undefined;
  }
  #arm(grant: Grant) {
    this.#clear();
    // One outstanding challenge. Neither sending it nor waiting on a
    // blocked socket may extend the deadline.
    this.#deadline = this.#now() + 10000;
    this.#timer = this.#clock.schedule(2000, () => {
      if (this.#grant !== grant) return;
      this.expire();
      if (this.#grant !== grant || this.#deadline === undefined) return;
      this.#challenge = ++this.#nonce;
      grant.holder.challenge?.(grant.number, this.#challenge);
      this.#timer = this.#clock.schedule(
        Math.min(8000, Math.max(0, this.#deadline - this.#now())),
        () => {
          if (this.#grant === grant) this.#expireGrant();
        },
      );
    });
  }
  #expireGrant() {
    const grant = this.#grant;
    if (!grant || this.#deadline === undefined) return;
    grant.isTaken = true;
    const seq = this.#release(grant.holder, true);
    grant.holder.lost(grant.number, {
      reason: "lease-expired",
      ...(seq !== undefined && { seq }),
    });
  }
  /** Also checked synchronously before a delayed timer can run. */
  expire() {
    if (this.#deadline !== undefined && this.#now() >= this.#deadline)
      this.#expireGrant();
  }
  renew(holder: Holder, number: number, nonce: number) {
    const grant = this.find(holder, number);
    if (!grant || nonce !== this.#challenge) return false;
    this.#arm(grant);
    return true;
  }

  #grant: { number: number; holder: Holder; isTaken: boolean } | undefined;
  #last = 0;
  readonly #record: (body: EventBody) => number;
  readonly #changed: (holder: Holder | undefined) => void;

  /**
   * `record` returns the number of the event. `changed` hears of each new holder. It
   * must not call back into this.
   */
  constructor(
    record: (body: EventBody) => number,
    changed: (holder: Holder | undefined) => void,
    clock: Clock,
  ) {
    this.#clock = clock;
    this.#record = record;
    this.#changed = changed;
  }

  get isHeld(): boolean {
    return this.#grant !== undefined;
  }

  /** Whoever has control, if anyone does. */
  get holder(): Holder | undefined {
    return this.#grant?.holder;
  }

  /** The grant held at invocation, if the caller has control. */
  grantOf(holder: Holder): number | undefined {
    this.expire();
    return this.#grant?.holder === holder ? this.#grant.number : undefined;
  }

  /**
   * A missing or replaced expected grant fails even for an existing holder.
   * Returns the grant, or undefined if another holder has control and
   * `takeover` is false. Asking again returns the same grant.
   */
  acquire(
    holder: Holder,
    takeover: boolean,
    expectedGrant?: number,
    lease = false,
  ): Grant | undefined {
    this.expire();
    const last = this.#grant;
    if (expectedGrant !== undefined && last?.number !== expectedGrant)
      return undefined;
    if (last?.holder === holder) return lease ? undefined : last;
    if (last !== undefined) {
      if (!takeover) return undefined;
      last.isTaken = true;
    }
    const grant = { number: ++this.#last, holder, isTaken: false };
    this.#clear();
    this.#grant = grant;
    if (lease) this.#arm(grant);
    const client = holder.origin?.();
    const seq = this.#record({
      ...(client && { client }),
      kind: "control",
      state: "acquired",
      grant: grant.number,
      takeover: last !== undefined,
    });
    last?.holder.lost(last.number, {
      reason: "takeover",
      ...(client && { by: client }),
      seq,
    });
    this.#changed(holder);
    return grant;
  }

  /** The current grant, if this holder has it under this number. */
  find(holder: Holder, number: number): Grant | undefined {
    this.expire();
    const grant = this.#grant;
    return grant?.holder === holder && grant.number === number
      ? grant
      : undefined;
  }

  /**
   * Give up control, if this holder has it. Commands that were accepted before
   * are still sent.
   */
  release(holder: Holder, leaving = false): void {
    this.expire();
    if (
      leaving &&
      this.#grant?.holder === holder &&
      this.#deadline !== undefined
    )
      this.#grant.isTaken = true;
    this.#release(holder);
  }
  /** Returns the number of the event, if this holder had control. */
  #release(holder: Holder, expired = false): number | undefined {
    const grant = this.#grant;
    if (grant?.holder !== holder) return undefined;
    this.#clear();
    this.#grant = undefined;
    const client = holder.origin?.();
    const seq = this.#record({
      kind: "control",
      state: "released",
      ...(expired && { reason: "lease-expired" as const }),
      grant: grant.number,
      ...(client && { client }),
    });
    this.#changed(undefined);
    return seq;
  }

  /** The connection ended, and control with it. */
  end(): void {
    this.#clear();
    const grant = this.#grant;
    this.#grant = undefined;
    grant?.holder.lost(grant.number, { reason: "connection-ended" });
    if (grant !== undefined) this.#changed(undefined);
  }
}
