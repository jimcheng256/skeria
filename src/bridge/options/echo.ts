import { ECHO } from "../../telnet/options/echo.ts";
import type { TelnetOption } from "../../telnet/options/option.ts";
import type { BridgeContext } from "./context.ts";

/**
 * RFC 857. The bridge offers to echo only while the game hides what is typed,
 * as for a password, and never echoes anything. So the client shows nothing.
 * It refuses a client that asks for echo, and never echoes for the client.
 */
export const echo: TelnetOption<BridgeContext> = { code: ECHO, accepts: [] };
