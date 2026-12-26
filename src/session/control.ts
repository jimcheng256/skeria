import type { ClientOrigin, EventBody } from "./event.ts";

/** Why a holder lost control without giving it up. */
export type LossReason = "takeover" | "connection-ended";

/** Whoever may hold control. Each client has one of these. */
export interface Holder {
  /** Must not call back into the session. */
  readonly lost: (grant: number, reason: LossReason, by?: ClientOrigin) => void;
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
  #grant: { number: number; holder: Holder; isTaken: boolean } | undefined;
  #last = 0;
  readonly #record: (body: EventBody) => void;
  readonly #changed: (holder: Holder | undefined) => void;

  /** `changed` hears of each new holder. It must not call back into this. */
  constructor(
    record: (body: EventBody) => void,
    changed: (holder: Holder | undefined) => void = () => undefined,
  ) {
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
  ): Grant | undefined {
    const last = this.#grant;
    if (expectedGrant !== undefined && last?.number !== expectedGrant)
      return undefined;
    if (last?.holder === holder) return last;
    if (last !== undefined) {
      if (!takeover) return undefined;
      last.isTaken = true;
    }
    const grant = { number: ++this.#last, holder, isTaken: false };
    this.#grant = grant;
    const client = holder.origin?.();
    this.#record({
      ...(client && { client }),
      kind: "control",
      state: "acquired",
      grant: grant.number,
      takeover: last !== undefined,
    });
    last?.holder.lost(last.number, "takeover", client);
    this.#changed(holder);
    return grant;
  }

  /** The current grant, if this holder has it under this number. */
  find(holder: Holder, number: number): Grant | undefined {
    const grant = this.#grant;
    return grant?.holder === holder && grant.number === number
      ? grant
      : undefined;
  }

  /**
   * Give up control, if this holder has it. Commands that were accepted before
   * are still sent.
   */
  release(holder: Holder): void {
    const grant = this.#grant;
    if (grant?.holder !== holder) return;
    this.#grant = undefined;
    const client = holder.origin?.();
    this.#record({
      kind: "control",
      state: "released",
      grant: grant.number,
      ...(client && { client }),
    });
    this.#changed(undefined);
  }

  /** The connection ended, and control with it. */
  end(): void {
    const grant = this.#grant;
    this.#grant = undefined;
    grant?.holder.lost(grant.number, "connection-ended");
    if (grant !== undefined) this.#changed(undefined);
  }
}
