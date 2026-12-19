const LF = 10;

export interface ByteLine {
  /** Without its newline. Valid only until the next line is requested. */
  readonly bytes: Uint8Array;
  /** False for a last line that has no newline. */
  readonly whole: boolean;
}

export class LineTooLongError extends Error {
  override name = "LineTooLongError";
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(
    parts.reduce((sum, { length }) => sum + length, 0),
  );
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

/** Divide bytes into lines. Throws if a line is over the limit. */
export async function* splitLines(
  pieces: AsyncIterable<Uint8Array>,
  maximumBytes = Number.POSITIVE_INFINITY,
): AsyncGenerator<ByteLine> {
  let held: Uint8Array[] = [];
  let heldBytes = 0;
  const check = (length: number) => {
    if (heldBytes + length > maximumBytes)
      throw new LineTooLongError(`a line is over ${maximumBytes} bytes`);
  };
  for await (const piece of pieces) {
    let start = 0;
    for (;;) {
      const end = piece.indexOf(LF, start);
      if (end === -1) break;
      check(end - start);
      const last = piece.subarray(start, end);
      const bytes = heldBytes === 0 ? last : join([...held, last]);
      held = [];
      heldBytes = 0;
      yield { bytes, whole: true };
      start = end + 1;
    }
    if (start === piece.length) continue;
    check(piece.length - start);
    held.push(piece.slice(start));
    heldBytes += piece.length - start;
  }
  if (heldBytes > 0) yield { bytes: join(held), whole: false };
}

/** The pieces of a stream. Stopping early leaves the stream open. */
export async function* readPieces(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
