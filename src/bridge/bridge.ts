import { withDeadline } from "../runtime/deadline.ts";
import { hasCode } from "../runtime/errors.ts";
import {
  listenLoopback,
  type LoopbackServer,
} from "../runtime/local-server.ts";
import {
  BridgedConnection,
  type KernelLink,
  type TelnetConnection,
} from "./connection.ts";

/**
 * The port that MUD clients connect to. A setting, so that an option or the
 * configuration file can supply another later.
 */
export const bridgePort = 7575;

/** How long clients have to finish once the bridge stops. */
const stopMilliseconds = 2_000;

export interface BridgeOptions {
  /** The session's name, for messages. */
  readonly name: string;
  /** 0 lets the system choose, which only tests should need. */
  readonly port: number;
  /** A new connection to the session's kernel. Throws if it is not running. */
  readonly connect: () => Promise<KernelLink>;
  /** Each new MUD client takes control. */
  readonly takeover: boolean;
  /** How many events back each MUD client begins. */
  readonly last: number;
  /** The bridge is listening. */
  readonly listening: (address: string, port: number) => Promise<void>;
  /** Stop the bridge, and leave the session running. */
  readonly signal: AbortSignal;
}

/** Why the bridge stopped. */
export type BridgeEnd = "session-ended" | "stopped";

/**
 * Serve a running session to MUD clients over Telnet, until the session ends
 * or the signal stops the bridge. Each client has a kernel connection of its
 * own. The bridge itself keeps one more, which only waits for the end.
 */
export async function runBridge(options: BridgeOptions): Promise<BridgeEnd> {
  const watcher = await options.connect();
  try {
    await watcher.expect("hello");
    const server = await listen(options.port);
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= server.close());
    const connections = new Set<BridgedConnection>();
    const finished = new Set<Promise<unknown>>();
    try {
      await options.listening(server.address, server.port);
      const accepting = (async () => {
        for await (const telnet of server.connections) {
          const done = serve(telnet, options, connections);
          finished.add(done);
          void done.finally(() => finished.delete(done));
        }
      })();
      accepting.catch(() => undefined);
      const ended = untilBye(watcher);
      const stopped = aborted(options.signal);
      const end = await Promise.race([ended, stopped]);
      if (end === "stopped")
        for (const connection of connections)
          connection.stop("-- the bridge has stopped");
      await close();
      // Each client has its own goodbye from the kernel.
      await withDeadline(
        Promise.allSettled([...finished]),
        stopMilliseconds,
        "stopping",
      ).catch(() => {
        for (const connection of connections)
          connection.stop("-- the bridge has stopped");
      });
      return end;
    } finally {
      await close();
    }
  } finally {
    watcher.close();
  }
}

async function listen(port: number): Promise<LoopbackServer> {
  try {
    return await listenLoopback(port);
  } catch (error) {
    if (hasCode(error, "EADDRINUSE"))
      throw new Error(`port ${port} is in use by another program`, {
        cause: error,
      });
    throw error;
  }
}

async function serve(
  telnet: TelnetConnection,
  options: BridgeOptions,
  connections: Set<BridgedConnection>,
): Promise<void> {
  let kernel: KernelLink;
  try {
    kernel = await options.connect();
  } catch {
    await refuse(telnet, `-- the session "${options.name}" cannot be reached`);
    return;
  }
  const connection = new BridgedConnection({
    telnet,
    kernel,
    takeover: options.takeover,
    last: options.last,
  });
  connections.add(connection);
  try {
    await connection.run();
  } catch {
    // The connection has said what went wrong to its client.
  } finally {
    connections.delete(connection);
  }
}

/** Say why, and hang up. */
async function refuse(telnet: TelnetConnection, text: string): Promise<void> {
  const writer = telnet.writable.getWriter();
  await withDeadline(
    writer.write(new TextEncoder().encode(`${text}\r\n`)),
    stopMilliseconds,
    "refusing",
  ).catch(() => undefined);
  telnet.close();
}

async function untilBye(watcher: KernelLink): Promise<BridgeEnd> {
  for (;;) {
    const message = await watcher.receive().catch(() => undefined);
    if (message === undefined || message.type === "bye") return "session-ended";
  }
}

function aborted(signal: AbortSignal): Promise<BridgeEnd> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve("stopped");
    else
      signal.addEventListener("abort", () => {
        resolve("stopped");
      });
  });
}
