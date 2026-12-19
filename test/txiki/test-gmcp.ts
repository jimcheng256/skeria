import { defaultDescription } from "../../src/telnet/description.ts";
import { greeting as announced } from "./dialogue.ts";
import { equal, runSuite, test } from "./suite.ts";
import { divisions, parse, Transcript, wire } from "./transcript.ts";

const on = [255, 251, 201];
const off = [255, 252, 201];
const agreed = [255, 253, 201];
const frame = (...payload: (number | string)[]) =>
  wire(255, 250, 201, ...payload, 255, 240);
const data = JSON.stringify({
  client: "Skeria",
  version: defaultDescription.version,
});
const hello = [
  ...frame(`Core.Hello ${data}`),
  ...frame('Core.Supports.Set ["Char 1","Room 1"]'),
];
const greeting = [...announced.bytes];
const begun = [
  ["option", "remote 201 on"],
  ["gmcp", "sent", "Core.Hello", data],
  ["gmcp", "sent", "Core.Supports.Set", '["Char 1","Room 1"]'],
];

test("it is asked for first, and introduces itself when accepted", () => {
  const transcript = new Transcript();
  transcript.protocol.start();
  equal(transcript.replies.splice(0), greeting);
  equal(transcript.events, [], "a request is not an event");
  transcript.protocol.receive(Uint8Array.from(on));
  equal(transcript.replies.splice(0), hello);
  equal(transcript.events.splice(0), begun);
  // Off and on again, it needs introducing again.
  transcript.protocol.receive(Uint8Array.from([...on, ...off, ...on]));
  equal(transcript.replies, [255, 254, 201, ...agreed, ...hello]);
  equal(transcript.events, [["option", "remote 201 off"], ...begun]);
});

test("a refusal leaves it off, without a word", () => {
  const transcript = new Transcript();
  transcript.protocol.start();
  transcript.protocol.receive(Uint8Array.from([...off, ...wire("a")]));
  equal(transcript.replies, greeting);
  equal(transcript.events, [["text", "a"]]);
  equal(transcript.protocol.speaksGmcp, false);
});

test("it introduces itself under the name it was given", () => {
  const description = {
    ...defaultDescription,
    name: 'A "B"',
    version: "9",
    gmcpPackages: [],
  };
  equal(parse([Uint8Array.from(on)], description).events.slice(1), [
    ["gmcp", "sent", "Core.Hello", '{"client":"A \\"B\\"","version":"9"}'],
    ["gmcp", "sent", "Core.Supports.Set", "[]"],
  ]);
});

const messages: [what: string, (number | string)[], string[]][] = [
  ["JSON", ['Room.Info {"num": 12}'], ["Room.Info", '{"num": 12}']],
  ["no data", ["Core.Goodbye"], ["Core.Goodbye"]],
  ["a space but no data", ["Core.Goodbye "], ["Core.Goodbye"]],
  ["broken JSON", ["X.Y  {a b"], ["X.Y", " {a b"]],
  ["an unknown package", ["no-such thing"], ["no-such", "thing"]],
  ["other characters", ["A é\n\u001b[1m"], ["A", "é\n\u001b[1m"]],
  ["half a character at its end", ["A b", 0xc3], ["A", "b\ufffd"]],
  ["invalid UTF-8", ["A ", 0xc3, "b", 255, 255], ["A", "\ufffdb\ufffd"]],
];

for (const [what, payload, wanted] of messages)
  test(`a message with ${what} is passed on as it is`, () => {
    const input = [...on, ...wire("a"), ...frame(...payload), ...wire("b")];
    for (const pieces of divisions(Uint8Array.from(input))) {
      const { events, diagnostics, replies } = parse(pieces);
      equal(events, [
        ...begun,
        ["text", "a"],
        ["gmcp", "received", ...wanted],
        ["text", "b"],
      ]);
      equal(diagnostics, []);
      equal(replies, [...agreed, ...hello]);
    }
  });

test("a message without a package is dropped", () => {
  for (const input of [
    [...on, ...frame()],
    [...on, ...frame(" {}")],
  ]) {
    const { events, diagnostics } = parse([Uint8Array.from(input)]);
    equal(diagnostics.length, 1);
    equal(events.filter((event) => event[1] === "received").length, 0);
  }
});

test("a message is kept even if the server never agreed", () => {
  const transcript = new Transcript();
  transcript.protocol.start();
  const early = frame("Client.GUI {}");
  // Before the answer, and after each kind of answer.
  transcript.protocol.receive(
    Uint8Array.from([...early, ...on, ...off, ...early]),
  );
  equal(transcript.events, [
    ["gmcp", "received", "Client.GUI", "{}"],
    ...begun,
    ["option", "remote 201 off"],
    ["gmcp", "received", "Client.GUI", "{}"],
  ]);
  equal(transcript.replies, [...greeting, ...hello, 255, 254, 201]);
  equal(transcript.diagnostics, []);
});

test("the longest message is kept whole", () => {
  const long = "x".repeat(64 * 1024 - 2);
  const { events } = parse([
    Uint8Array.from([...on, ...frame(`A ${long}`), ...frame(`A ${long}x`)]),
  ]);
  equal(events.slice(3), [["gmcp", "received", "A", long]]);
});

await runSuite();
