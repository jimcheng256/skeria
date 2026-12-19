import type { TelnetOption } from "./option.ts";

export const END_OF_RECORD = 25;

/** RFC 885. While it is on, the server may mark prompts with the EOR command. */
export const endOfRecord: TelnetOption = {
  code: END_OF_RECORD,
  accepts: ["remote"],
  asks: "remote",
};
