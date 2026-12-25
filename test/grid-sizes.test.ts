import assert from "node:assert/strict";
import { test } from "node:test";
import { grid, sizes } from "./grid-sizes.ts";
import { splitLines, LineTooLongError } from "../src/split-lines.ts";

test("compact rows reconstruct the same sparse and dense cells", () => {
  for (const dense of [false, true]) {
    const compact = grid(50, dense, true);
    const verbose = grid(50, dense, false);
    assert.ok("rows" in compact && "cells" in verbose);
    const { palette, rows } = compact;
    const cells = rows.flatMap((row, y) =>
      Array.from(row).flatMap((digit, x) =>
        digit === "0" ? [] : [{ x, y, glyph: palette[Number(digit)] }],
      ),
    );
    assert.deepEqual(cells, verbose.cells);
  }
  const [payload, request, notice] = sizes(grid(50, true, true));
  assert.ok(payload < request && payload < notice && request < 65536);
  assert.ok(sizes(grid(50, true, false))[1] > 65536);
});
for (const limit of [65536, 524288]) {
  test(`UTF-8 framing at ${limit} bytes excludes LF across reads`, async () => {
    async function* pieces(extra: number) {
      yield Buffer.from("a".repeat(limit - 3 + extra));
      await Promise.resolve();
      yield Buffer.from([0xe5]);
      yield Buffer.from([0xb1, 0xb1, 10, 98, 10]);
    }
    async function lengths(extra: number) {
      const result = [];
      for await (const line of splitLines(pieces(extra), limit))
        result.push(line.bytes.length);
      return result;
    }
    assert.deepEqual(await lengths(0), [limit, 1]);
    await assert.rejects(lengths(1), LineTooLongError);
  });
}
