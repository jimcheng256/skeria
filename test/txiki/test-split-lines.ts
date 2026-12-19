import { LineTooLongError, splitLines } from "../../src/split-lines.ts";
import { equal, runSuite, test } from "./suite.ts";

/** Deliver every piece in the same buffer, as a runtime may. */
async function* reused(pieces: readonly string[]) {
  const buffer = new Uint8Array(64);
  for (const piece of pieces) {
    await Promise.resolve();
    const { written } = new TextEncoder().encodeInto(piece, buffer);
    yield buffer.subarray(0, written);
  }
}

async function split(pieces: readonly string[], maximumBytes?: number) {
  const found: string[] = [];
  try {
    for await (const { bytes, whole } of splitLines(
      reused(pieces),
      maximumBytes,
    ))
      found.push(String.fromCharCode(...bytes) + (whole ? "" : "…"));
  } catch (error) {
    if (!(error instanceof LineTooLongError)) throw error;
    found.push("too long");
  }
  return found;
}

test("lines are joined however they arrive", async () => {
  const wanted = ["one", "", "two", "end\u2026"];
  equal(await split(["one\n\ntwo\nend"]), wanted);
  equal(await split(Array.from("one\n\ntwo\nend")), wanted);
  equal(await split(["o", "ne\n\nt", "wo\ne", "nd"]), wanted);
});

test("the limit covers the whole line and nothing else", async () => {
  equal(await split(["abcd\nabcd\n"], 4), ["abcd", "abcd"]);
  equal(await split(["ab", "cd", "\n"], 4), ["abcd"]);
  equal(await split(["ab\nabcde\n"], 4), ["ab", "too long"]);
  equal(await split(["abc", "de"], 4), ["too long"]);
  equal(await split(["abc", "de\n"], 4), ["too long"]);
});

await runSuite();
