import type { TelnetOption } from "../../telnet/options/option.ts";
import type { BridgeContext } from "./context.ts";
import { echo } from "./echo.ts";
import { endOfRecord } from "./end-of-record.ts";
import { windowSize } from "./window-size.ts";

/**
 * Every option that the bridge supports with a MUD client, in the order in
 * which it announces them. All others are refused, including SUPPRESS-GO-AHEAD,
 * so that GA can still mark prompts for a client that refuses EOR.
 */
export const bridgeOptions: readonly TelnetOption<BridgeContext>[] = [
  endOfRecord,
  windowSize,
  echo,
];
