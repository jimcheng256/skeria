/**
 * What an option found out, beyond being on or off. Each is recorded as an event
 * with the same fields.
 */
export type OptionReport =
  /** The server and Skeria agreed on a character set. */
  { readonly kind: "charset"; readonly charset: Charset };

export type Charset = "UTF-8" | "US-ASCII";
