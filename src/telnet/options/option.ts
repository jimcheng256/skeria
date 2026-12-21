import type { ClientDescription } from "../description.ts";
import type { OptionReport } from "./reports.ts";

/** `remote` options describe what the server does, `local` what we do. */
export type Side = "local" | "remote";

/** What an option can do. Effects happen at once and in stream order. */
export interface OptionChannel {
  /** Send a subnegotiation for this option. The payload is escaped for it. */
  send(payload: readonly number[]): void;
  /** Record what this option found out. */
  report(report: OptionReport): void;
  /** Something was dropped or could not be used. */
  diagnostic(message: string): void;
}

/** One option's part in one connection, with whatever state it needs. */
export interface OptionHandler {
  /** The option was turned on or off, and the answer has been sent. */
  changed?(side: Side, enabled: boolean): void;
  /**
   * A subnegotiation arrived while the option was on, or before the server
   * answered our offer. The payload is unescaped
   * and can be empty.
   */
  receive?(payload: Uint8Array): void;
}

/**
 * A Telnet option that Skeria supports. Each has a file of its own in this
 * folder and a place in the list in `index.ts`. Options do not know each other.
 * `Context` is what each connection gives its options: Skeria's own
 * description as a client, or whatever a server side needs.
 */
export interface TelnetOption<Context = ClientDescription> {
  readonly code: number;
  /**
   * The sides that the other end may offer or ask for. Whatever it says in
   * answer to our own request is accepted on any side.
   */
  readonly accepts: readonly Side[];
  /** The side to offer or ask for when the connection opens, if any. */
  readonly asks?: Side;
  /** Hear subnegotiations even while the option is off. */
  readonly alwaysListens?: boolean;
  /** Called once for every connection. Absent if being on is all there is. */
  readonly open?: (channel: OptionChannel, context: Context) => OptionHandler;
}
