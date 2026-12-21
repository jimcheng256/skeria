/**
 * What an option found out, beyond being on or off. Each is recorded as an event
 * with the same fields.
 */
export type OptionReport =
  /** The server and Skeria agreed on a character set. */
  | { readonly kind: "charset"; readonly charset: Charset }
  | ({ readonly kind: "gmcp" } & GmcpMessage)
  /** The size of the window that the server was told. */
  | {
      readonly kind: "window";
      readonly columns: number;
      readonly rows: number;
    };

export type Charset = "UTF-8" | "US-ASCII";

export interface GmcpMessage {
  readonly direction: "received" | "sent";
  readonly package: string;
  /** The rest of the message as text, usually JSON. Absent if there is none. */
  readonly data?: string;
}
