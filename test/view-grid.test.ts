import assert from "node:assert/strict";
import { test } from "node:test";
import { grid, validRows, validSize } from "../examples/view-grid.ts";

test("synthetic views share an origin and fit the data budget", () => {
  const size = { width: 128, height: 128 };
  assert.ok(validSize(size));
  const rows = grid(size, 4);
  assert.ok(validRows(rows, size));
  assert.deepEqual(grid({ width: 4, height: 2 }, 4), ["4567", "5678"]);
  assert.deepEqual(
    rows.slice(0, 2).map((row) => row.slice(0, 4)),
    ["4567", "5678"],
  );
  assert.ok(
    Buffer.byteLength(
      JSON.stringify({
        publisher: "p".repeat(36),
        view: "v".repeat(64),
        request: "r".repeat(64),
        revision: Number.MAX_SAFE_INTEGER,
        data: rows,
      }),
    ) < 32768,
  );
});
test("reject invalid dimensions and malformed grid rows", () => {
  assert.ok(validSize({ width: 1, height: 1 }));
  for (const n of [undefined, null, 0, -1, 1.5, 129, Infinity, "40"]) {
    assert.equal(validSize({ width: n, height: 40 }), false);
    assert.equal(validSize({ width: 40, height: n }), false);
  }
  for (const rows of [null, [], ["0"], ["000"], ["00", "00"], ["xx"], [42]])
    assert.equal(validRows(rows, { width: 2, height: 1 }), false);
});
