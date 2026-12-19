import type { ClientDescription } from "./description.ts";
import type { OptionHandler, Side, TelnetOption } from "./options/option.ts";
import type { OptionReport } from "./options/reports.ts";
import {
  DO,
  DONT,
  encodeSubnegotiation,
  IAC,
  WILL,
  WONT,
  type Verb,
} from "./tokenizer.ts";

export interface NegotiationObserver {
  /** Bytes to send now. */
  reply(bytes: Uint8Array): void;
  option(side: Side, option: number, enabled: boolean): void;
  report(report: OptionReport): void;
  diagnostic(message: string): void;
}

interface Entry {
  readonly option: TelnetOption;
  readonly enabled: Set<Side>;
  /** Asked for, and not answered yet. */
  readonly requested: Set<Side>;
  readonly handler: OptionHandler | undefined;
}

/**
 * Turns options on and off for one connection, whatever they mean. A message
 * that asks for the current state gets no answer, and neither does the server's
 * answer to a request of ours. That is what prevents loops.
 */
export class Negotiation {
  readonly #observer: NegotiationObserver;
  readonly #entries: ReadonlyMap<number, Entry>;

  constructor(
    options: readonly TelnetOption[],
    description: ClientDescription,
    observer: NegotiationObserver,
  ) {
    this.#observer = observer;
    this.#entries = new Map(
      options.map((option) => {
        const channel = {
          send: (payload: readonly number[]) => {
            observer.reply(encodeSubnegotiation(option.code, payload));
          },
          report: (report: OptionReport) => {
            observer.report(report);
          },
          diagnostic: (message: string) => {
            observer.diagnostic(message);
          },
        };
        const handler = option.open?.(channel, description);
        return [
          option.code,
          { option, enabled: new Set(), requested: new Set(), handler },
        ];
      }),
    );
  }

  /** Ask once for each option that is worth asking for. */
  start(): void {
    for (const { option, requested } of this.#entries.values()) {
      if (option.asks === undefined) continue;
      requested.add(option.asks);
      this.#reply(option.asks === "remote" ? DO : WILL, option.code);
    }
  }

  isEnabled(side: Side, option: number): boolean {
    return this.#entries.get(option)?.enabled.has(side) ?? false;
  }

  receive(verb: Verb, option: number): void {
    const side: Side = verb === WILL || verb === WONT ? "remote" : "local";
    const enabled = verb === WILL || verb === DO;
    const [yes, no] =
      side === "remote" ? ([DO, DONT] as const) : ([WILL, WONT] as const);
    const entry = this.#entries.get(option);
    // Whatever the server says about an option that we asked for is its answer.
    const isAnswer = entry?.requested.delete(side) ?? false;
    if (enabled === this.isEnabled(side, option)) return;
    // An option that is not supported is never on, so this is an offer.
    if (entry === undefined || !entry.option.accepts.includes(side)) {
      this.#reply(no, option);
      return;
    }
    if (enabled) entry.enabled.add(side);
    else entry.enabled.delete(side);
    if (!isAnswer) this.#reply(enabled ? yes : no, option);
    this.#observer.option(side, option, enabled);
    entry.handler?.changed?.(side, enabled);
  }

  subnegotiation(option: number, payload: Uint8Array): void {
    const entry = this.#entries.get(option);
    if (entry?.handler?.receive === undefined || entry.enabled.size === 0)
      this.#observer.diagnostic(`ignored subnegotiation for option ${option}`);
    else entry.handler.receive(payload);
  }

  #reply(verb: Verb, option: number): void {
    this.#observer.reply(new Uint8Array([IAC, verb, option]));
  }
}
