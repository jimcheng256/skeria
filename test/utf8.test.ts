import assert from "node:assert/strict";
import { test } from "node:test";
import { Utf8Filter } from "../src/telnet/utf8.ts";

/*
 * This runs under Node because Node's decoder follows the standard. The one in
 * txiki.js does not, so it cannot judge the filter.
 */
const standard = new TextDecoder("utf-8", { ignoreBOM: true });

test("every code point is released by its last byte", () => {
  const filter = new Utf8Filter();
  const encoder = new TextEncoder();
  let wrong = 0;
  for (let point = 0; point <= 0x10ffff; point++) {
    if (point >= 0xd800 && point <= 0xdfff) continue;
    const character = String.fromCodePoint(point);
    const bytes = encoder.encode(character);
    const last = bytes.length - 1;
    for (let at = 0; at <= last; at++)
      if (
        filter.push(bytes.subarray(at, at + 1)) !==
        (at === last ? character : "")
      )
        wrong++;
  }
  assert.equal(wrong, 0);
});

test("damaged input decodes as the standard says, however it is split", () => {
  const edges = [
    0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf,
    0xe0, 0xe1, 0xec, 0xed, 0xee, 0xef, 0xf0, 0xf1, 0xf3, 0xf4, 0xf5, 0xff,
  ];
  for (const a of edges)
    for (const b of edges)
      for (const c of edges)
        for (const d of edges) {
          const bytes = new Uint8Array([a, b, c, d]);
          const wanted = standard.decode(bytes);
          const whole = new Utf8Filter();
          const split = new Utf8Filter();
          let pieces = "";
          for (let at = 0; at < 4; at++)
            pieces += split.push(bytes.subarray(at, at + 1));
          const decoded = [
            whole.push(bytes) + whole.end(),
            pieces + split.end(),
          ];
          if (decoded.some((text) => text !== wanted))
            assert.deepEqual(decoded, [wanted, wanted], bytes.join(" "));
        }
});
