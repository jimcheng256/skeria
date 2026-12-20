import type { SessionEvent } from "../session/event.ts";
import { ECHO } from "../telnet/options/echo.ts";

/**
 * Whether the game hides input from this event on, as it does for a password.
 * Returns undefined if the event changes nothing.
 */
export function hidesInput(event: SessionEvent): boolean | undefined {
  if (event.kind === "connection") return false;
  return event.kind === "option" &&
    event.option === ECHO &&
    event.side === "remote"
    ? event.enabled
    : undefined;
}
