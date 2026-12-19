import { equal, runSuite, test } from "./suite.ts";
import { divisions, parse, Transcript, wire } from "./transcript.ts";

const on = [255, 253, 24];
const off = [255, 254, 24];
const send = [255, 250, 24, 1, 255, 240];
const is = (name: string) => wire(255, 250, 24, 0, name, 255, 240);
const will = [255, 251, 24];

test("each request gets the next name, and the last one twice", () => {
  const input = Uint8Array.from([on, send, send, send, send, send].flat());
  for (const pieces of divisions(input)) {
    const { replies, events, diagnostics } = parse(pieces);
    equal(
      replies,
      [
        will,
        is("Skeria"),
        is("xterm-256color"),
        is("MTTS 269"),
        is("MTTS 269"),
        is("Skeria"),
      ].flat(),
    );
    equal(events, [["option", "local 24 on"]]);
    equal(diagnostics, []);
  }
});

test("turning it off and on starts the list again", () => {
  const input = Uint8Array.from([on, send, send, off, on, send].flat());
  equal(
    parse([input]).replies,
    [
      will,
      is("Skeria"),
      is("xterm-256color"),
      [255, 252, 24],
      will,
      is("Skeria"),
    ].flat(),
  );
});

test("a request before the server agrees is answered, and counts", () => {
  const input = Uint8Array.from([send, on, send].flat());
  for (const pieces of divisions(input)) {
    const transcript = new Transcript();
    transcript.protocol.start();
    transcript.replies.length = 0;
    for (const piece of pieces) transcript.protocol.receive(piece);
    equal(transcript.replies, [...is("Skeria"), ...is("xterm-256color")]);
    equal(transcript.events, [["option", "local 24 on"]]);
    equal(transcript.diagnostics, []);
  }
});

test("nothing is said unasked, or in answer to nonsense", () => {
  equal(parse([Uint8Array.from(on)]).replies, will);
  for (const payload of [[], [0], [2], [1, 1]]) {
    const request = [...on, 255, 250, 24, ...payload, 255, 240, ...send];
    const { replies, diagnostics } = parse([Uint8Array.from(request)]);
    equal(replies, [...will, ...is("Skeria")]);
    equal(diagnostics.length, 1);
  }
  const { replies, diagnostics } = parse([Uint8Array.from(send)]);
  equal([replies.length, diagnostics.length], [0, 1], "while it is off");
});

await runSuite();
