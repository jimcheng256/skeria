import { charset } from "./charset.ts";
import { echo } from "./echo.ts";
import { endOfRecord } from "./end-of-record.ts";
import { gmcp } from "./gmcp.ts";
import type { TelnetOption } from "./option.ts";
import { suppressGoAhead } from "./suppress-go-ahead.ts";
import { terminalType } from "./terminal-type.ts";
import { windowSize } from "./window-size.ts";

/**
 * Every option that Skeria supports, in the order in which it announces them. All
 * others are refused.
 */
export const supportedOptions: readonly TelnetOption[] = [
  windowSize,
  suppressGoAhead,
  terminalType,
  charset,
  endOfRecord,
  gmcp,
  echo,
];
