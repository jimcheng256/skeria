import type { ByteStreams } from "../transport/upstream.ts";
import { withDeadline } from "./deadline.ts";

const closeMilliseconds = 2_000;

export interface LocalConnection extends ByteStreams {
  close(): void;
}

export interface LocalServer {
  /** Ends when the server closes. */
  readonly connections: AsyncGenerator<LocalConnection>;
  close(): Promise<void>;
}

type Accept = (
  type: unknown,
  handle: { close(): void },
  format: unknown,
) => PipeSocket | undefined;

/**
 * In txiki.js 26.11.0 a client that disconnects before it is accepted ends the
 * whole process: macOS then refuses getpeername(), and the runtime throws where
 * nothing can catch it. So this replaces the runtime's own method with one that
 * drops such a client. It fails if the method is gone, because then the
 * runtime has changed and this needs another look.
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
  return {
    connections: accepted(readable),
    close: async () => {
      server.close();
      await withDeadline(server.closed, closeMilliseconds, "closing").catch(
        () => undefined,
      );
    },
  };
}

async function* accepted(
  sockets: ReadableStream<PipeSocket | undefined>,
): AsyncGenerator<LocalConnection> {
  const reader = sockets.getReader();
  for (;;) {
    const { value: socket, done } = await reader.read();
    if (done) return;
    if (socket === undefined) continue;
    socket.closed.catch(() => undefined);
    const streams = await socket.opened.catch(() => undefined);
    if (streams === undefined) continue;
    yield {
      readable: streams.readable,
      writable: streams.writable,
      close: () => {
        socket.close();
      },
    };
  }
}
