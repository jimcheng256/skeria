import type { EventBody } from "./event.ts";

/** Why a holder lost control without giving it up. */
export type LossReason = "takeover" | "connection-ended";

/** Whoever may hold control. Each client has one of these. */
export interface Holder {
  /** Must not call back into the session. */
  readonly lost: (grant: number, reason: LossReason) => void;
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

  constructor(record: (body: EventBody) => void) {
    this.#record = record;
  }

  get isHeld(): boolean {
    return this.#grant !== undefined;
  }

  /**
   * Returns the grant, or undefined if another holder has control and
   * `takeover` is false. Asking again returns the same grant.
   */
  acquire(holder: Holder, takeover: boolean): Grant | undefined {
    const last = this.#grant;
    if (last?.holder === holder) return last;
    if (last !== undefined) {
      if (!takeover) return undefined;
      last.isTaken = true;
    }
    const grant = { number: ++this.#last, holder, isTaken: false };
    this.#grant = grant;
    this.#record({
      kind: "control",
      state: "acquired",
      grant: grant.number,
      takeover: last !== undefined,
    });
    last?.holder.lost(last.number, "takeover");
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
    this.#record({ kind: "control", state: "released", grant: grant.number });
  }

  /** The connection ended, and control with it. */
  end(): void {
    const grant = this.#grant;
    this.#grant = undefined;
    grant?.holder.lost(grant.number, "connection-ended");
  }
}
