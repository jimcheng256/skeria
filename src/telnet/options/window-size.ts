import type { TelnetOption } from "./option.ts";

export const NAWS = 31;

const twoBytes = (size: number) => [(size >> 8) & 255, size & 255];

/** The size as RFC 1073 describes it, before escaping. */
export const windowSizePayload = (columns: number, rows: number): number[] => [
  ...twoBytes(columns),
  ...twoBytes(rows),
];

/**
 * RFC 1073. The protocol sends the size when the option is turned on, and again
 * each time it changes, because the size belongs to the session and not to one
 * connection.
 */
export const windowSize: TelnetOption = {
  code: NAWS,
  accepts: ["local"],
  asks: "local",
};
