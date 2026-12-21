import type { TelnetOption } from "../../telnet/options/option.ts";
import { NAWS } from "../../telnet/options/window-size.ts";
import type { BridgeContext } from "./context.ts";

const size = (high: number, low: number) => (high << 8) | low;

/**
 * RFC 1073. The bridge asks each client for the size of its window, which it
 * may lend to the session. A size of 0 means that the client does not know
 * it, and is not passed on.
 */
export const windowSize: TelnetOption<BridgeContext> = {
  code: NAWS,
  accepts: ["remote"],
  asks: "remote",
  open: (channel, context) => ({
    receive: (payload) => {
      if (payload.length !== 4) {
        channel.diagnostic(
          `ignored a window size of ${payload.length} bytes, not 4`,
        );
        return;
      }
      const [a = 0, b = 0, c = 0, d = 0] = payload;
      const columns = size(a, b);
      const rows = size(c, d);
      if (columns > 0 && rows > 0) context.sized(columns, rows);
    },
  }),
};
