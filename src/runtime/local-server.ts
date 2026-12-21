import type { ByteStreams } from "../transport/upstream.ts";
import { withDeadline } from "./deadline.ts";

const closeMilliseconds = 2_000;

export interface LocalConnection extends ByteStreams {
  /** The other end's address and port. Only TCP connections have one. */
  readonly peer?: { readonly address: string; readonly port: number };
  close(): void;
}

export interface LocalServer {
  /** Ends when the server closes. */
  readonly connections: AsyncGenerator<LocalConnection, void>;
  close(): Promise<void>;
}

type Accept = (
  type: unknown,
  handle: { close(): void },
  format: unknown,
) => unknown;

/**
 * In txiki.js 26.11.0 a client that disconnects before it is accepted ends the
 * whole process: macOS then refuses getpeername(), and the runtime throws where
 * nothing can catch it. So this replaces the runtime's own method with one that
 * drops such a client. It fails if the method is gone, because then the
 * runtime has changed and this needs another look.
 *
 * TCP clients that close or reset first were accepted safely in a probe, but
 * TCP servers have the same method, and the guard costs nothing.
 */
function tolerateEarlyExits(server: object): void {
  const target = server as { _createAcceptedSocket?: Accept };
  const accept = target._createAcceptedSocket;
  if (typeof accept !== "function")
    throw new Error("this txiki.js version accepts clients in another way");
  target._createAcceptedSocket = (type, handle, format) => {
    try {
      return accept.call(server, type, handle, format);
    } catch {
      handle.close();
      return undefined;
    }
  };
}

/** Listen on a Unix socket. Nothing may exist at the path. */
export async function listenLocal(path: string): Promise<LocalServer> {
  const server = await tjs.listen("pipe", path);
  tolerateEarlyExits(server);
  const { readable } = await server.opened;
  return serving(server, accepted(readable));
}

/** What a loopback server is listening on. */
export interface LoopbackServer extends LocalServer {
  readonly address: string;
  readonly port: number;
}

export const loopbackAddress = "127.0.0.1";

/**
 * Listen for TCP on the loopback address only, so that no other computer can
 * connect. Port 0 lets the system choose, which only tests should need. A port
 * in use fails with the code `EADDRINUSE`.
 */
export async function listenLoopback(port: number): Promise<LoopbackServer> {
  const server = await tjs.listen("tcp", loopbackAddress, port);
  tolerateEarlyExits(server);
  const { readable, localAddress, localPort } = await server.opened;
  return {
    ...serving(server, accepted(readable)),
    address: localAddress,
    port: localPort,
  };
}

function serving(
  server: { close(): void; readonly closed: Promise<void> },
  connections: AsyncGenerator<LocalConnection, void>,
): LocalServer {
  return {
    connections,
    close: async () => {
      server.close();
      await withDeadline(server.closed, closeMilliseconds, "closing").catch(
        () => undefined,
      );
    },
  };
}

interface Accepted {
  readonly opened: Promise<
    ByteStreams & { remoteAddress?: string; remotePort?: number }
  >;
  readonly closed: Promise<void>;
  close(): void;
}

async function* accepted(
  sockets: ReadableStream<Accepted | undefined>,
): AsyncGenerator<LocalConnection, void> {
  const reader = sockets.getReader();
  for (;;) {
    const { value: socket, done } = await reader.read();
    if (done) return;
    if (socket === undefined) continue;
    socket.closed.catch(() => undefined);
    const streams = await socket.opened.catch(() => undefined);
    if (streams === undefined) continue;
    const { remoteAddress, remotePort } = streams;
    yield {
      readable: streams.readable,
      writable: streams.writable,
      ...(remoteAddress !== undefined &&
        remotePort !== undefined && {
          peer: { address: remoteAddress, port: remotePort },
        }),
      close: () => {
        socket.close();
      },
    };
  }
}
