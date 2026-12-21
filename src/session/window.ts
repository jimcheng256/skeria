import type { Clock } from "../clock.ts";
import { lentFloor } from "../service/messages.ts";
import type { Holder } from "./control.ts";

export interface Size {
  readonly columns: number;
  readonly rows: number;
}

/** How a session decides what size of window the server is told. */
export interface WindowPolicy extends Size {
  /** Whether the client in control may lend its own size. */
  readonly follow: boolean;
}

/** The size that the server is told, and whether a client lent it. */
export interface Applied extends Size {
  readonly lent: boolean;
}

/** A change waits until the size has been still for this long. */
export const windowSettle = 300;

const isSame = (a: Applied, b: Applied) =>
  a.columns === b.columns && a.rows === b.rows && a.lent === b.lent;

/**
 * Decides the size that the server is told. Under a fixed policy, that is the
 * preset. Under follow, it is the size lent by the client in control, if it
 * has lent one, and otherwise the preset. A change is applied after the size
 * has been still for a moment, except when control passes to a client that
 * has lent a size, which is applied at once.
 */
export class Window {
  readonly policy: WindowPolicy;
  readonly #clock: Clock;
  readonly #apply: (applied: Applied) => void;
  readonly #lent = new Map<Holder, Size>();
  #holder: Holder | undefined;
  #applied: Applied;
  #lender: Holder | undefined;
  #cancel: (() => void) | undefined;

  /** `apply` hears of each change. It must not call back into this. */
  constructor(
    policy: WindowPolicy,
    clock: Clock,
    apply: (applied: Applied) => void,
  ) {
    this.policy = policy;
    this.#clock = clock;
    this.#apply = apply;
    this.#applied = this.#wanted();
  }

  /** The size in effect, which the server is told when it asks. */
  get applied(): Applied {
    return this.#applied;
  }

  /** Whose size is in effect, if it comes from a client. */
  get lender(): Holder | undefined {
    return this.#lender;
  }

  /**
   * Lend a size, or withdraw one with undefined. Returns whether it applies,
   * now or after the wait, which is only under follow and while this holder
   * has control.
   */
  lend(holder: Holder, size: Size | undefined): boolean {
    if (size === undefined) this.#lent.delete(holder);
    else
      this.#lent.set(holder, {
        columns: Math.max(lentFloor.columns, size.columns),
        rows: Math.max(lentFloor.rows, size.rows),
      });
    const applies = this.policy.follow && holder === this.#holder;
    if (applies) this.#change(false);
    return applies;
  }

  /** Control passed to this holder, or ended with undefined. */
  controlled(holder: Holder | undefined): void {
    this.#holder = holder;
    const isLender = holder !== undefined && this.#lent.has(holder);
    this.#change(this.policy.follow && isLender);
  }

  /** The holder has gone, and with it any size it lent. */
  forget(holder: Holder): void {
    this.lend(holder, undefined);
  }

  /** Stop waiting to apply a change. */
  close(): void {
    this.#cancel?.();
    this.#cancel = undefined;
  }

  #wanted(): Applied {
    const lent =
      this.policy.follow && this.#holder !== undefined
        ? this.#lent.get(this.#holder)
        : undefined;
    const { columns, rows } = lent ?? this.policy;
    return { columns, rows, lent: lent !== undefined };
  }

  #change(isAtOnce: boolean): void {
    this.close();
    if (isSame(this.#wanted(), this.#applied)) {
      this.#lender = this.#applied.lent ? this.#holder : undefined;
      return;
    }
    if (isAtOnce) {
      this.#settle();
      return;
    }
    this.#cancel = this.#clock.schedule(windowSettle, () => {
      this.#cancel = undefined;
      this.#settle();
    });
  }

  #settle(): void {
    const wanted = this.#wanted();
    if (isSame(wanted, this.#applied)) return;
    this.#applied = wanted;
    this.#lender = wanted.lent ? this.#holder : undefined;
    this.#apply(wanted);
  }
}
