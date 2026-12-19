import type { TelnetOption } from "./option.ts";

export const ECHO = 1;

/**
 * RFC 857. While it is on, the server says that it shows what is typed. Servers
 * turn it on and then show nothing, to hide passwords.
 */
export const echo: TelnetOption = { code: ECHO, accepts: ["remote"] };
