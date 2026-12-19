import { DO, DONT, WILL, WONT, type Verb } from "./tokenizer.ts";

export const ECHO = 1;
export const SUPPRESS_GO_AHEAD = 3;
export const END_OF_RECORD = 25;

/** `remote` options describe what the server does, `local` what we do. */
export type Side = "local" | "remote";

/**
 * Options to accept when the server raises them. Refusing the server's
 * SUPPRESS_GO_AHEAD leaves it free to mark prompts with GA.
 */
const accepted: Readonly<Record<Side, ReadonlySet<number>>> = {
  remote: new Set([ECHO, END_OF_RECORD]),
  local: new Set([SUPPRESS_GO_AHEAD]),
};

export interface Decision {
  /** The answer to send, if one is due. */
  readonly reply?: readonly [Verb, number];
  /** Present when the option was turned on or off. */
  readonly change?: {
    readonly side: Side;
    readonly option: number;
    readonly enabled: boolean;
  };
}

/**
 * Negotiation that only ever answers. Because nothing is requested from this
 * end, each side of an option is simply on or off. A message that asks for the
 * current state gets no answer, which is what prevents loops.
 */
export class OptionStates {
  readonly #enabled: Readonly<Record<Side, Set<number>>> = {
    local: new Set(),
    remote: new Set(),
  };

  isEnabled(side: Side, option: number): boolean {
    return this.#enabled[side].has(option);
  }

  receive(verb: Verb, option: number): Decision {
    const side: Side = verb === WILL || verb === WONT ? "remote" : "local";
    const enabled = verb === WILL || verb === DO;
    const [yes, no] =
      side === "remote" ? ([DO, DONT] as const) : ([WILL, WONT] as const);
    if (enabled === this.isEnabled(side, option)) return {};
    if (enabled && !accepted[side].has(option)) return { reply: [no, option] };
    if (enabled) this.#enabled[side].add(option);
    else this.#enabled[side].delete(option);
    return {
      reply: [enabled ? yes : no, option],
      change: { side, option, enabled },
    };
  }
}
