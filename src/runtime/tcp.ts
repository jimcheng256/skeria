import type { ByteStreams, Dial } from "../transport/upstream.ts";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Every address for a host, in the order to try them. */
export type Resolver = (host: string) => Promise<string[]>;

async function lookup(host: string): Promise<string[]> {
  const found = await tjs.lookup(host, { all: true });
  const addresses = Array.isArray(found) ? found : [found];
  return [...new Set(addresses.map(({ ip }) => ip))];
}

/**
 * Connect over plain TCP, trying each resolved address in turn. The caller
 * owns the deadline, so one unresponsive address can use all of it.
 */
export function dialTcp(
  host: string,
  port: number,
  resolve: Resolver = lookup,
): Dial {
  const closed = Promise.withResolvers<undefined>();
  let socket: TCPSocket | undefined;
  let cancelled = false;

  const attempt = async (): Promise<ByteStreams> => {
    const failures: string[] = [];
    for (const ip of await resolve(host)) {
      if (cancelled) break;
      const candidate = new TCPSocket(ip, port, { noDelay: true });
      socket = candidate;
      const released = candidate.closed.catch(() => undefined);
      try {
        const streams = await candidate.opened;
        void released.then(() => {
          closed.resolve(undefined);
        });
        return streams;
      } catch (error) {
        failures.push(`${ip}: ${describe(error)}`);
        await released;
        socket = undefined;
      }
    }
    throw new Error(cancelled ? "cancelled" : failures.join("; "));
  };

  const opened = attempt();
  opened.catch(() => {
    closed.resolve(undefined);
  });
  return {
    opened,
    closed: closed.promise,
    close() {
      cancelled = true;
      // A name lookup cannot be cancelled, but it holds nothing to release.
      if (socket === undefined) closed.resolve(undefined);
      else socket.close();
    },
  };
}
