/* Starting a new session with the name of one that has ended. */
import type { KernelClient } from "../cli/kernel-client.ts";
import type { Message, Status } from "../service/messages.ts";
import { hasCode } from "../runtime/errors.ts";
import { Cancelled, nameHeldCode } from "../runtime/launch.ts";

/** What reconnecting needs: a way to start a session, and to find one. */
export interface SessionLinks {
  /**
   * Start a new session with the same name, host and port, and return once it
   * is connected. Rejects with Cancelled, or with why it failed.
   */
  readonly start: (signal: AbortSignal) => Promise<void>;
  /** Connect to the session of this name, or undefined if none is listening. */
  readonly connect: () => Promise<KernelClient | undefined>;
}

export interface Reconnected {
  readonly client: KernelClient;
  readonly hello: { readonly name: string; readonly session: string };
}

/** How long to wait between looks at a kernel that is still ending. */
export const reconnectRetryMilliseconds = 100;
/** How long a kernel that has ended may keep its name. */
export const reconnectWaitMilliseconds = 3_000;

export interface ReconnectOptions extends SessionLinks {
  /** The session that ended. */
  readonly previous: string;
  readonly signal: AbortSignal;
  /** Rejects with Cancelled if the signal is aborted first. */
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Reconnect: start a new session with the same name, host and port, and
 * connect to it. If another client has already started one, connect to that
 * one instead. A kernel that has ended may hold the name for a moment, so wait
 * for it, up to a limit.
 */
export async function reconnect(
  options: ReconnectOptions,
): Promise<Reconnected> {
  const { signal, start } = options;
  const sleep = options.sleep ?? abortableSleep;
  let waited = 0;
  for (;;) {
    if (signal.aborted) throw new Cancelled();
    const found = await look(options);
    if (found !== undefined && found !== "ending") return found;
    if (found === "ending") {
      // The old kernel still has the name.
      if (waited >= reconnectWaitMilliseconds)
        throw new Error("the session that ended still has the name");
      await sleep(reconnectRetryMilliseconds, signal);
      waited += reconnectRetryMilliseconds;
      continue;
    }
    try {
      await start(signal);
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      // Somebody may have the name now: another client, or the old kernel.
      const holder = await look(options);
      if (holder !== undefined && holder !== "ending") return holder;
      // A kernel that is starting holds the name before it listens.
      const isHeld = holder === "ending" || hasCode(error, nameHeldCode);
      if (!isHeld) throw error;
      if (holder === undefined && waited >= reconnectWaitMilliseconds)
        throw error;
      if (holder === undefined) {
        await sleep(reconnectRetryMilliseconds, signal);
        waited += reconnectRetryMilliseconds;
      }
      continue;
    }
    const started = await look(options);
    if (started !== undefined && started !== "ending") return started;
    throw new Error("the new session ended at once");
  }
}

/**
 * Who has the name: a session to join, the one that ended, or nobody. A kernel
 * that is stopping may refuse a client, and counts as ending.
 */
async function look({
  connect,
  previous,
}: ReconnectOptions): Promise<Reconnected | "ending" | undefined> {
  const client = await connect();
  if (client === undefined) return undefined;
  try {
    const hello = await client.expect("hello");
    if (hello.session !== previous) return { client, hello };
  } catch {
    // It went away while being asked.
  }
  client.close();
  return "ending";
}

function abortableSleep(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, milliseconds);
    const cancel = () => {
      clearTimeout(timer);
      reject(new Cancelled());
    };
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export interface Running {
  readonly client: KernelClient;
  readonly hello: Extract<Message, { type: "hello" }>;
  readonly status: Status;
}

/**
 * Rejoin: the session with this ID, if it still has the name and is connected
 * to the game. Only a client's socket was lost, then.
 */
export async function findRunning(
  connect: () => Promise<KernelClient | undefined>,
  session: string,
): Promise<Running | undefined> {
  // A socket that refuses, or is gone, has no session to rejoin.
  const client = await connect().catch(() => undefined);
  if (client === undefined) return undefined;
  try {
    const hello = await client.expect("hello");
    if (hello.session === session) {
      await client.request("status");
      const { status } = await client.expect("status");
      if (status.connection.name === "connected")
        return { client, hello, status };
    }
  } catch {
    // It went away while being asked.
  }
  client.close();
  return undefined;
}
