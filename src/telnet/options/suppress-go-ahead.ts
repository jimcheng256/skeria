import type { TelnetOption } from "./option.ts";

/**
 * RFC 858. Skeria never sends GA, so it offers to suppress its own. It refuses
 * the server's offer, which leaves the server free to mark prompts with GA.
 */
export const suppressGoAhead: TelnetOption = {
  code: 3,
  accepts: ["local"],
  asks: "local",
};
