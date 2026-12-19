import { defaultDescription } from "../../src/telnet/description.ts";
import { equal, runSuite, test } from "./suite.ts";
import { divisions, parse } from "./transcript.ts";

const on = [255, 253, 31];
const off = [255, 254, 31];
const will = [255, 251, 31];
const size = (...payload: number[]) => [255, 250, 31, ...payload, 255, 240];

test("the size is sent each time the option is turned on", () => {
  const input = Uint8Array.from([on, on, off, on].flat());
  for (const pieces of divisions(input)) {
    const { replies, events, diagnostics } = parse(pieces);
    equal(
      replies,
      [
        will,
        size(0, 100, 0, 24),
        [255, 252, 31],
        will,
        size(0, 100, 0, 24),
      ].flat(),
    );
    equal(events, [
      ["option", "local 31 on"],
      ["option", "local 31 off"],
      ["option", "local 31 on"],
    ]);
    equal(diagnostics, []);
  }
});

test("any size can be described, and 255 is doubled", () => {
  for (const [columns, rows, payload] of [
    [80, 255, [0, 80, 0, 255, 255]],
    [300, 0, [1, 44, 0, 0]],
    [65_535, 65_280, [255, 255, 255, 255, 255, 255, 0]],
  ] as const) {
    const description = { ...defaultDescription, columns, rows };
    equal(parse([Uint8Array.from(on)], description).replies, [
      ...will,
      ...size(...payload),
    ]);
  }
});

await runSuite();
