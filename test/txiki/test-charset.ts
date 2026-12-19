import { equal, runSuite, test } from "./suite.ts";
import { divisions, parse, wire } from "./transcript.ts";

const on = [255, 251, 42];
const agreed = [255, 253, 42];
const frame = (...payload: (number | string)[]) =>
  wire(255, 250, 42, ...payload, 255, 240);
const accepted = (name: string) => frame(2, name);
const rejected = frame(3);
const request = frame(1, ";UTF-8;US-ASCII");

const requests: [
  request: (number | string)[],
  answer: string,
  charset: string,
][] = [
  [[";UTF-8"], "UTF-8", "UTF-8"],
  [[";ISO-8859-1;US-ASCII;utf-8"], "utf-8", "UTF-8"],
  [[" Big5 Utf8"], "Utf8", "UTF-8"],
  [["|KOI8-R|us-ascii"], "us-ascii", "US-ASCII"],
  [[";ANSI_X3.4-1968;ASCII"], "ASCII", "US-ASCII"],
  [["[TTABLE]", 1, ";UTF-8;Big5"], "UTF-8", "UTF-8"],
  // The separator can be any byte, even one that Telnet escapes.
  [[255, 255, "Big5", 255, 255, "UTF-8"], "UTF-8", "UTF-8"],
];

for (const [request, answer, charset] of requests)
  test(`${JSON.stringify(request)} gets ${answer}`, () => {
    const input = Uint8Array.from([...on, ...frame(1, ...request)]);
    for (const pieces of divisions(input)) {
      const { replies, events, diagnostics } = parse(pieces);
      equal(replies, [...agreed, ...accepted(answer)]);
      equal(events, [
        ["option", "remote 42 on"],
        ["charset", charset],
      ]);
      equal(diagnostics, []);
    }
  });

test("a request without a usable name is rejected", () => {
  for (const request of [
    [],
    [";"],
    [";;"],
    [";ISO-8859-1;Big5"],
    // Without a separator, this is a list with that one strange separator.
    ["UTF-8"],
    ["[TTABLE]"],
    ["[TTABLE]", 1],
    [";", 0xc3, 0xa9],
  ]) {
    const input = Uint8Array.from([...on, ...frame(1, ...request)]);
    const { replies, events } = parse([input]);
    equal(replies, [...agreed, ...rejected], JSON.stringify(request));
    equal(events, [["option", "remote 42 on"]]);
  }
});

test("the server may ask for the option instead of offering it", () => {
  const { replies, events } = parse([
    Uint8Array.from([255, 253, 42, ...frame(1, ";UTF-8")]),
  ]);
  // Skeria makes its own request then, and still answers the server's.
  equal(replies, [255, 251, 42, ...request, ...accepted("UTF-8")]);
  equal(events, [
    ["option", "local 42 on"],
    ["charset", "UTF-8"],
  ]);
});

test("the server can answer Skeria's request", () => {
  const ask = [255, 253, 42];
  for (const [answer, charset] of [
    ["UTF-8", "UTF-8"],
    ["utf-8", "UTF-8"],
    ["us-ascii", "US-ASCII"],
  ] as const) {
    const input = Uint8Array.from([...ask, ...frame(2, answer)]);
    for (const pieces of divisions(input)) {
      const { replies, events, diagnostics } = parse(pieces);
      equal(replies, [255, 251, 42, ...request]);
      equal(events[1], ["charset", charset]);
      equal(diagnostics, []);
    }
  }
  const refused = parse([Uint8Array.from([...ask, ...frame(3)])]);
  equal(refused.events.length, 1, "a refusal changes nothing");
  equal(refused.diagnostics, []);
  // One answer is expected, and only to what was asked.
  for (const answers of [
    [...frame(2, "Big5")],
    [...frame(2, "UTF-8"), ...frame(2, "US-ASCII")],
    [...frame(3), ...frame(2, "UTF-8")],
    [255, 254, 42, ...on, ...frame(2, "UTF-8")],
  ])
    equal(parse([Uint8Array.from([...ask, ...answers])]).diagnostics.length, 1);
});

test("only a new choice is reported", () => {
  const { replies, events } = parse([
    Uint8Array.from([
      ...on,
      ...frame(1, ";UTF-8"),
      ...frame(1, ";utf-8"),
      ...frame(1, ";Big5"),
      ...frame(1, ";US-ASCII"),
    ]),
  ]);
  equal(
    replies,
    [
      agreed,
      accepted("UTF-8"),
      accepted("utf-8"),
      rejected,
      accepted("US-ASCII"),
    ].flat(),
  );
  equal(events.slice(1), [
    ["charset", "UTF-8"],
    ["charset", "US-ASCII"],
  ]);
});

test("the choice is recorded between the text around it", () => {
  const { events } = parse([
    Uint8Array.from([...on, ...wire("a"), ...frame(1, ";UTF-8"), ...wire("b")]),
  ]);
  equal(events.slice(1), [
    ["text", "a"],
    ["charset", "UTF-8"],
    ["text", "b"],
  ]);
});

test("other messages get no answer", () => {
  for (const payload of [[], [2, "UTF-8"], [3], [4, 1], [9]]) {
    const input = Uint8Array.from([...on, ...frame(...payload)]);
    const { replies, diagnostics } = parse([input]);
    equal(replies, agreed);
    equal(diagnostics.length, 1);
  }
  const { replies, diagnostics } = parse([Uint8Array.from(frame(1, ";UTF-8"))]);
  equal([replies.length, diagnostics.length], [0, 1], "while it is off");
});

await runSuite();
