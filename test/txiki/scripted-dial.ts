import type { ByteStreams, Dial } from "../../src/transport/upstream.ts";

/** A connection that delivers exactly the reads it is given. */
export function scriptedDial() {
  const closed = Promise.withResolvers<undefined>();
  let incoming: ReadableStreamDefaultController<Uint8Array> | undefined;
  const streams: ByteStreams = {
    readable: new ReadableStream({
      start: (controller) => {
        incoming = controller;
      },
    }),
    writable: new WritableStream(),
  };
  let finished = false;
  const finish = () => {
    if (!finished) incoming?.close();
    finished = true;
  };
  const dial = (): Dial => ({
    opened: Promise.resolve(streams),
    closed: closed.promise,
    close: () => {
      closed.resolve(undefined);
      finish();
    },
  });
  return {
    dial,
    deliver: (piece: Uint8Array) => incoming?.enqueue(piece),
    finish,
  };
}
