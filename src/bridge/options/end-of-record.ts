import { END_OF_RECORD } from "../../telnet/options/end-of-record.ts";
import type { TelnetOption } from "../../telnet/options/option.ts";
import type { BridgeContext } from "./context.ts";

/**
 * RFC 885. The bridge offers to mark prompts with EOR. A client that refuses
 * gets GA instead.
 */
export const endOfRecord: TelnetOption<BridgeContext> = {
  code: END_OF_RECORD,
  accepts: ["local"],
  asks: "local",
};
