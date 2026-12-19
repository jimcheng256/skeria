import type { Dial } from "../../src/transport/upstream.ts";

/**
 * A server that delivers exactly the reads it is given and notes what it gets.
 * Each dial starts a new connection.
 */
export function scriptedDial() {
  const sent: string[] = [];
  let gate: PromiseWithResolvers<undefined> | undefined;
  let finish: () => void = () => undefined;
  let deliver: (piece: Uint8Array) => void = () => undefined;
  let dials = 0;

  const dial = (): Dial => {
    dials++;
    const closed = Promise.withResolvers<undefined>();
    let finished = false;
    const readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        deliver = (piece) => {
          controller.enqueue(piece);
        };
        finish = () => {
          if (!finished) controller.close();
          finished = true;
        };
      },
    });
    const end = finish;
    const writable = new WritableStream<Uint8Array>({
      write: async (bytes) => {
        await gate?.promise;
        sent.push(String.fromCharCode(...bytes));
      },
    });
    return {
      opened: Promise.resolve({ readable, writable }),
      closed: closed.promise,
      close: () => {
        closed.resolve(undefined);
        end();
      },
    };
  };
  return {
    dial,
    sent,
    get dials() {
      return dials;
    },
    deliver: (piece: Uint8Array) => {
      deliver(piece);
    },
    finish: () => {
      finish();
    },
    /** Stop taking what is sent, until resume(). */
    pause: () => {
      gate = Promise.withResolvers<undefined>();
    },
    resume: () => {
      gate?.resolve(undefined);
      gate = undefined;
    },
  };
}
