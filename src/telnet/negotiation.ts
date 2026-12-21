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

interface Entry<Context> {
  readonly option: TelnetOption<Context>;
  readonly enabled: Set<Side>;
  /** Asked for, and not answered yet. */
  readonly requested: Set<Side>;
  /**
   * What `request` wants once the answer comes, where that is not what was
   * asked for. Absent where it is.
   */
  readonly wanted: Map<Side, boolean>;
  readonly handler: OptionHandler | undefined;
}

/**
 * Turns options on and off for one connection, whatever they mean. It serves
 * either end: `remote` is always the other end, and `local` this one. A message
 * that asks for the current state gets no answer, and neither does the other end's
 * answer to a request of ours. That is what prevents loops.
 */
export class Negotiation<Context = ClientDescription> {
  readonly #observer: NegotiationObserver;
  readonly #entries: ReadonlyMap<number, Entry<Context>>;

  constructor(
    options: readonly TelnetOption<Context>[],
    context: Context,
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
        const handler = option.open?.(channel, context);
        const entry: Entry<Context> = {
          option,
          enabled: new Set(),
          requested: new Set(),
          wanted: new Map(),
          handler,
        };
        return [option.code, entry];
      }),
    );
  }

  /** Announce what Skeria offers and asks for, all at once. */
  start(): void {
    const announcement: number[] = [];
    for (const { option, requested } of this.#entries.values()) {
      if (option.asks === undefined) continue;
      requested.add(option.asks);
      const verb = option.asks === "remote" ? DO : WILL;
      announcement.push(IAC, verb, option.code);
    }
    if (announcement.length > 0)
      this.#observer.reply(new Uint8Array(announcement));
  }

  isEnabled(side: Side, option: number): boolean {
    return this.#entries.get(option)?.enabled.has(side) ?? false;
  }

  /**
   * Ask the other end to turn a listed option on or off, on one side. Turning
   * one off takes effect at once, because the other end must agree. Turning one
   * on waits for its answer. A request made while another is unanswered waits
   * for that answer, and then asks again if it still needs to.
   */
  request(side: Side, option: number, enabled: boolean): void {
    const entry = this.#entries.get(option);
    if (entry === undefined)
      throw new RangeError(`option ${option} is not listed`);
    if (entry.requested.has(side)) {
      entry.wanted.set(side, enabled);
      return;
    }
    if (enabled === entry.enabled.has(side)) return;
    entry.requested.add(side);
    const [yes, no] =
      side === "remote" ? ([DO, DONT] as const) : ([WILL, WONT] as const);
    this.#reply(enabled ? yes : no, option);
    if (!enabled) this.#change(entry, side, false);
  }

  receive(verb: Verb, option: number): void {
    const side: Side = verb === WILL || verb === WONT ? "remote" : "local";
    const enabled = verb === WILL || verb === DO;
    const [yes, no] =
      side === "remote" ? ([DO, DONT] as const) : ([WILL, WONT] as const);
    const entry = this.#entries.get(option);
    // Whatever the other end says about an option that we asked for is its
    // answer.
    const isAnswer = entry?.requested.delete(side) ?? false;
    const wanted = entry?.wanted.get(side);
    entry?.wanted.delete(side);
    if (enabled !== this.isEnabled(side, option)) {
      // An option that is not supported is never on, so this is an offer.
      if (
        entry === undefined ||
        (!isAnswer && !entry.option.accepts.includes(side))
      ) {
        this.#reply(no, option);
        return;
      }
      if (!isAnswer) this.#reply(enabled ? yes : no, option);
      this.#change(entry, side, enabled);
    }
    if (wanted !== undefined) this.request(side, option, wanted);
  }

  #change(entry: Entry<Context>, side: Side, enabled: boolean): void {
    if (enabled) entry.enabled.add(side);
    else entry.enabled.delete(side);
    this.#observer.option(side, entry.option.code, enabled);
    entry.handler?.changed?.(side, enabled);
  }

  subnegotiation(option: number, payload: Uint8Array): void {
    const entry = this.#entries.get(option);
    // The other end can take our offer as settled and go on before it says so.
    const listens =
      entry !== undefined &&
      (entry.enabled.size > 0 ||
        entry.requested.size > 0 ||
        entry.option.alwaysListens === true);
    if (listens && entry.handler?.receive !== undefined)
      entry.handler.receive(payload);
    else
      this.#observer.diagnostic(`ignored subnegotiation for option ${option}`);
  }

  #reply(verb: Verb, option: number): void {
    this.#observer.reply(new Uint8Array([IAC, verb, option]));
  }
}
