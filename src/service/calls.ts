import type { Clock } from "../clock.ts";
import type {
  CallEvent,
  CallOutcome,
  ClientOrigin,
  JsonObject,
  JsonValue,
} from "../session/event.ts";
import type { OfferedCommand } from "./commands.ts";
import type { Message } from "./messages.ts";

/** How many calls of one client can be open. */
export const maximumOpenCalls = 16;

/** How long a quick command may take, unless the caller says otherwise. */
export const quickMilliseconds = 30_000;

/** A client, as the caller or the provider of a command. */
export interface CallParty {
  /** Send it soon, without waiting for the client to read it. */
  notify(message: Message): void;
  /** The same, but only the latest one of each call matters. */
  notifyProgress(call: number, text: string): void;
  forgetProgress(call: number): void;
}

/** A client and its name at the time. */
export interface NamedParty {
  readonly party: CallParty;
  readonly origin: ClientOrigin;
}

interface OpenCall {
  readonly caller: NamedParty;
  readonly provider: NamedParty;
  readonly stopTimer: () => void;
}

export interface CallRequest {
  readonly callerGrant?: number;
  readonly caller: NamedParty;
  readonly provider: NamedParty;
  readonly command: OfferedCommand;
  readonly arguments: JsonObject;
  readonly timeoutMs?: number;
}

/**
 * The calls that are under way. Each ends exactly once, and is never repeated
 * or given to another provider. Both ends of it are recorded in the history,
 * but a provider hears of a call only here, so reading history starts nothing.
 */
export class Calls {
  readonly #open = new Map<number, OpenCall>();
  readonly #clock: Clock;
  readonly #record: (event: CallEvent) => number;

  constructor(clock: Clock, record: (event: CallEvent) => number) {
    this.#clock = clock;
    this.#record = record;
  }

  /**
   * Returns the number of the call, or undefined if the caller has too many.
   * `accepted` runs before anyone else hears of it.
   */
  start(
    request: CallRequest,
    accepted: (call: number) => void,
  ): number | undefined {
    const { caller, provider, command } = request;
    let count = 0;
    for (const open of this.#open.values())
      if (open.caller.party === caller.party) count++;
    if (count >= maximumOpenCalls) return undefined;
    const content = { command: command.name, arguments: request.arguments };
    const call = this.#record({
      kind: "call",
      client: caller.origin,
      to: provider.origin,
      ...content,
    });
    const timeout =
      request.timeoutMs ??
      (command.mode === "task" ? undefined : quickMilliseconds);
    this.#open.set(call, {
      caller,
      provider,
      stopTimer:
        timeout === undefined
          ? () => undefined
          : this.#clock.schedule(timeout, () => {
              this.#end(call, "timed-out");
            }),
    });
    accepted(call);
    provider.party.notify({
      type: "call",
      ...(request.callerGrant !== undefined && {
        callerGrant: request.callerGrant,
      }),
      call,
      client: caller.origin,
      ...content,
    });
    return call;
  }

  /** Each of these returns false if the party has no such call open. */
  reply(
    provider: CallParty,
    call: number,
    outcome: "done" | "failed",
    text: string,
    data?: JsonValue,
  ): boolean {
    if (this.#open.get(call)?.provider.party !== provider) return false;
    this.#end(call, outcome, { text, ...(data !== undefined && { data }) });
    return true;
  }

  progress(provider: CallParty, call: number, text: string): boolean {
    const open = this.#open.get(call);
    if (open?.provider.party !== provider) return false;
    open.caller.party.notifyProgress(call, text);
    return true;
  }

  cancel(caller: CallParty, call: number): boolean {
    if (this.#open.get(call)?.caller.party !== caller) return false;
    this.#end(call, "cancelled");
    return true;
  }

  /** End what a client that leaves has called or was asked to do. */
  leave(party: CallParty): void {
    for (const [call, { caller, provider }] of [...this.#open])
      if (provider.party === party) this.#end(call, "provider-left");
      else if (caller.party === party) this.#end(call, "cancelled");
  }

  #end(
    call: number,
    outcome: CallOutcome,
    result: { readonly text?: string; readonly data?: JsonValue } = {},
  ): void {
    const open = this.#open.get(call);
    if (open === undefined) return;
    this.#open.delete(call);
    open.stopTimer();
    const { caller, provider } = open;
    // Time has no client.
    const by =
      outcome === "timed-out"
        ? undefined
        : outcome === "cancelled"
          ? caller.origin
          : provider.origin;
    const content = { call, outcome, ...result };
    this.#record({ kind: "call-ended", ...(by && { client: by }), ...content });
    caller.party.forgetProgress(call);
    caller.party.notify({ type: "call-ended", ...content });
    if (outcome === "cancelled" || outcome === "timed-out")
      provider.party.notify({ type: "call-stopped", call, reason: outcome });
  }
}
