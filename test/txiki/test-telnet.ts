import { encodeLine } from "../../src/telnet/protocol.ts";
import {
  maximumSubnegotiationBytes,
  Tokenizer,
} from "../../src/telnet/tokenizer.ts";
import { dialogue, expectedProtocol, greeting } from "./dialogue.ts";
import { everyOption } from "./seams.ts";
import { equal, runSuite, test } from "./suite.ts";
import { divisions, hex, parse, Transcript } from "./transcript.ts";

/** A small seeded generator, so a failure can be repeated. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % below;
  };
}

function cut(bytes: Uint8Array, next: (below: number) => number) {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < bytes.length;) {
    const length = 1 + next(12);
    pieces.push(bytes.subarray(at, at + length));
    at += length;
  }
  return pieces;
}

/** The dialogue as runs of server bytes, each followed by a client command. */
const runs: { server: number[]; command?: Uint8Array }[] = [{ server: [] }];
const expectedReplies: number[] = [...greeting.bytes];
for (const { from, bytes } of dialogue) {
  const run = runs.at(-1);
  if (run === undefined) throw new Error("no run");
  if (from === "server") run.server.push(...bytes);
  else if (from === "kernel") expectedReplies.push(...bytes);
  else {
    run.command = bytes;
    runs.push({ server: [] });
  }
}

/** The specification names GMCP messages, whose data depends on the version. */
const withoutData = (event: string[]) =>
  event[0] === "gmcp" ? event.slice(0, 3) : event;

function playDialogue(
  divide: (bytes: Uint8Array, run: number) => Uint8Array[],
): void {
  const transcript = new Transcript();
  transcript.protocol.start();
  for (const [index, { server, command }] of runs.entries()) {
    for (const piece of divide(new Uint8Array(server), index))
      transcript.protocol.receive(piece);
    if (command !== undefined)
      transcript.input(new TextDecoder().decode(command.slice(0, -2)));
  }
  transcript.protocol.end();
  equal(transcript.events.map(withoutData), expectedProtocol, "events");
  equal(transcript.replies, expectedReplies, "replies");
  equal(transcript.diagnostics, []);
}

test("the synthetic session reads the same at every split", () => {
  for (const [target, { server }] of runs.entries())
    for (const pieces of divisions(new Uint8Array(server)))
      playDialogue((bytes, run) => (run === target ? pieces : [bytes]));
});

test("the synthetic session reads the same in random pieces", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const next = random(seed);
    playDialogue((bytes) => cut(bytes, next));
  }
});

test("options read the same with any two seams among them", () => {
  const bytes = Uint8Array.from(everyOption);
  const whole = JSON.stringify(parse([bytes]));
  equal(whole.includes('"gmcp","received","Room.Info"'), true);
  for (let first = 0; first < bytes.length; first++)
    for (let second = first + 1; second <= bytes.length; second++) {
      const pieces = [
        bytes.subarray(0, first),
        bytes.subarray(first, second),
        bytes.subarray(second),
      ];
      if (JSON.stringify(parse(pieces)) !== whole)
        throw new Error(`differs when cut at ${first} and ${second}`);
    }
});

test("text before half an option is not held back", () => {
  for (const half of [
    "ff",
    "ff fb",
    "ff fa",
    "ff fa c9 78",
    "ff fa c9 78 ff",
  ]) {
    const transcript = new Transcript();
    transcript.protocol.receive(hex(`61 ${half}`));
    equal(transcript.events, [["text", "a"]], half);
  }
});

interface Case {
  name: string;
  input: string;
  events: string[][];
  replies?: string;
  diagnostics?: number;
}

const cases: Case[] = [
  {
    name: "an escaped IAC is data",
    input: "61 ff ff 62",
    events: [["text", "a\ufffdb"]],
  },
  {
    name: "EOR means nothing until it is negotiated",
    input: "61 ff ef 62",
    events: [["text", "ab"]],
  },
  {
    name: "EOR means nothing after it is turned off",
    input: "ff fb 19 ff ef ff fc 19 61 ff ef 62",
    events: [
      ["option", "remote 25 on"],
      ["prompt", "eor"],
      ["option", "remote 25 off"],
      ["text", "ab"],
    ],
    replies: "ff fd 19 ff fe 19",
  },
  {
    name: "a repeated offer is answered once",
    input: "ff fb 19 ff fb 19",
    events: [["option", "remote 25 on"]],
    replies: "ff fd 19",
  },
  {
    name: "turning off an option that is off gets no answer",
    input: "ff fc 01 ff fe 03 ff fc c9",
    events: [],
  },
  {
    name: "each side of an option is separate",
    input: "ff fb 01 ff fd 01 ff fd 03 ff fb 03 ff fe 03",
    events: [
      ["option", "remote 1 on"],
      ["option", "local 3 on"],
      ["option", "local 3 off"],
    ],
    replies: "ff fd 01 ff fc 01 ff fb 03 ff fe 03 ff fc 03",
  },
  {
    name: "unknown options are refused",
    input: "ff fb 56 ff fd 17 ff fb ff",
    events: [],
    replies: "ff fe 56 ff fc 17 ff fe ff",
  },
  {
    name: "a subnegotiation is dropped without touching the text",
    input: "61 ff fa c9 78 ff ff ff f0 62",
    events: [["text", "ab"]],
    diagnostics: 1,
  },
  {
    name: "prompt bytes inside a subnegotiation are payload",
    input: "ff fa c9 f9 ef ff f0 61",
    events: [["text", "a"]],
    diagnostics: 1,
  },
  {
    name: "a subnegotiation missing its end does not swallow what follows",
    input: "61 ff fa c9 78 ff f9 62 ff fa c9 ff fb 01 63",
    events: [
      ["text", "a"],
      ["prompt", "ga"],
      ["text", "b"],
      ["option", "remote 1 on"],
      ["text", "c"],
    ],
    replies: "ff fd 01",
    diagnostics: 2,
  },
  {
    name: "line endings are normalized",
    input: "61 0d 0a 62 0a 63 0d 00 64 0d 65 0d 0d 0a",
    events: [["text", "a\nb\nc\rd\re\r\n"]],
  },
  {
    name: "a control between CR and LF does not split the pair",
    input: "61 0d ff f9 0a 62",
    events: [
      ["text", "a"],
      ["prompt", "ga"],
      ["text", "\nb"],
    ],
  },
  {
    name: "a control inside a character does not damage it",
    input: "c3 ff fb 01 a9",
    events: [
      ["option", "remote 1 on"],
      ["text", "é"],
    ],
    replies: "ff fd 01",
  },
  {
    name: "a final CR is kept",
    input: "61 0d",
    events: [["text", "a\r"]],
  },
  {
    name: "a control cut short by the end is reported",
    input: "61 ff",
    events: [["text", "a"]],
    diagnostics: 1,
  },
  {
    name: "a character cut short by the end is replaced",
    input: "61 c3",
    events: [["text", "a\ufffd"]],
  },
];

for (const { name, input, events, replies, diagnostics } of cases)
  test(name, () => {
    for (const pieces of divisions(hex(input))) {
      const result = parse(pieces);
      equal(result.events, events, "events");
      equal(result.replies, replies ? [...hex(replies)] : [], "replies");
      equal(result.diagnostics.length, diagnostics ?? 0, "diagnostics");
    }
  });

test("text is published without waiting for its line to end", () => {
  const transcript = new Transcript();
  transcript.protocol.receive(hex("4e 61 6d 65 3a 20"));
  equal(transcript.events, [["text", "Name: "]]);
  // Only the unfinished character is held back.
  transcript.protocol.receive(hex("78 c3"));
  equal(transcript.events, [["text", "Name: x"]]);
});

test("subnegotiation payloads are unescaped", () => {
  const payloads: number[][] = [];
  const ignore = () => undefined;
  for (const pieces of divisions(hex("ff fa c9 78 ff ff 79 ff f0"))) {
    const tokenizer = new Tokenizer({
      data: ignore,
      command: ignore,
      negotiation: ignore,
      malformed: ignore,
      subnegotiation: (option, payload) => {
        payloads.push([option, ...payload]);
      },
    });
    for (const piece of pieces) tokenizer.push(piece);
    equal(payloads.splice(0), [[201, 0x78, 255, 0x79]]);
  }
});

test("a subnegotiation is limited to exactly 64 KiB", () => {
  for (const [extra, message] of [
    [0, "ignored subnegotiation for option 201"],
    [1, "subnegotiation 201 exceeded 65536 bytes"],
  ] as const) {
    const wire = new Uint8Array(maximumSubnegotiationBytes + extra + 6);
    wire.fill(0x78);
    wire.set([255, 250, 201]);
    wire.set([255, 240, 0x61], wire.length - 3);
    const result = parse(cut(wire, () => 4_000));
    equal(result.events, [["text", "a"]]);
    equal(result.diagnostics, [message]);
  }
});

test("hostile input never throws and reads the same in any pieces", () => {
  // Mostly Telnet and line-ending bytes, to reach unlikely sequences.
  const alphabet = hex(
    "ff ff ff fb fc fd fe fa f0 f9 ef 01 03 19 18 1f 2a c9 0d 0a 00 c3 a9 e2 98 83 61",
  );
  for (let seed = 1; seed <= 1_500; seed++) {
    const next = random(seed);
    const wire = Uint8Array.from(
      { length: 120 },
      () => alphabet[next(alphabet.length)] ?? 0,
    );
    const whole = JSON.stringify(parse([wire]));
    equal(JSON.stringify(parse(cut(wire, next))), whole, `seed ${seed}`);
  }
});

test("commands are encoded as one UTF-8 line", () => {
  equal([...encodeLine("é")], [0xc3, 0xa9, 13, 10]);
  equal([...encodeLine("")], [13, 10]);
  for (const line of ["a\nb", "a\r"]) {
    let name = "";
    try {
      encodeLine(line);
    } catch (error) {
      name = (error as Error).name;
    }
    equal(name, "RangeError");
  }
});

await runSuite();
