import {
  LineAssembler,
  maximumLineLength,
  maximumLineMarkup,
  type Line,
} from "../../src/session/lines.ts";
import { applySequence, plain } from "../../src/session/style.ts";
import { originalText } from "../../src/session/styled-text.ts";
import { TelnetProtocol } from "../../src/telnet/protocol.ts";
import { equal, runSuite, test } from "./suite.ts";

function assembler() {
  const lines: Line[] = [];
  const clock = { now: 0 };
  const assembled = new LineAssembler(
    () => clock.now,
    (line) => lines.push(line),
  );
  /** Such as "newline:text". */
  const shown = () =>
    lines.map(({ ending, content }) => `${ending}:${content.text}`);
  return { lines, clock, assembled, shown };
}

test("only text after the last newline stays in the tail", () => {
  const { assembled, shown } = assembler();
  assembled.push("one\ntwo\n\nthr");
  equal(shown(), ["newline:one", "newline:two", "newline:"]);
  equal(assembled.tail.text, "thr");
  assembled.push("ee");
  equal(shown().length, 3, "the tail is not a line");
  assembled.push("\n");
  equal(shown().at(-1), "newline:three");
  equal(assembled.tail.text, "");
});

test("a prompt mark ends the tail, even an empty one", () => {
  const { assembled, shown } = assembler();
  assembled.push("ready\n> ");
  assembled.prompt("ga");
  assembled.push("done\n");
  assembled.prompt("eor");
  equal(shown(), ["newline:ready", "ga:> ", "newline:done", "eor:"]);
});

test("closing finishes the tail only if there is one", () => {
  const { assembled, shown } = assembler();
  assembled.close();
  assembled.push("Goodb");
  assembled.close();
  assembled.close();
  equal(shown(), ["closed:Goodb"]);
});

test("stray carriage returns at the edges are dropped", () => {
  const { assembled, shown } = assembler();
  // LF CR line endings, CR CR LF, and a CR that overwrites within a line.
  assembled.push("a\n\rb\n\rc\r\n10%\r20%\n\r");
  equal(shown(), ["newline:a", "newline:b", "newline:c", "newline:10%\r20%"]);
  equal(assembled.tail.text, "");
  assembled.close();
  equal(shown().length, 4, "a lone CR is not a line");
});

test("a line is dated by its first byte after the last ending", () => {
  const { assembled, clock, lines } = assembler();
  const at = (now: number, step: () => void) => {
    clock.now = now;
    step();
  };
  at(10, () => {
    assembled.push("Na");
  });
  at(20, () => {
    assembled.push("me: ");
  });
  at(30, () => {
    assembled.prompt("ga");
  });
  at(40, () => {
    assembled.push("\n");
  });
  // A CR that completes an LF CR ending belongs to the line before it.
  at(50, () => {
    assembled.push("\r");
  });
  at(60, () => {
    assembled.push("x\ny");
  });
  // Part of a character starts a line before there is any text.
  at(70, () => {
    assembled.push("\n");
    assembled.begin();
  });
  at(80, () => {
    assembled.push("é\n");
  });
  equal(
    lines.map(({ content, started }) => [content.text, started]),
    [
      ["Name: ", 10],
      ["", 40],
      ["x", 60],
      ["y", 60],
      ["é", 70],
    ],
  );
});

test("an overlong line is cut at the limit wherever reads end", () => {
  // The limit falls in the middle of the emoji, which must stay whole.
  const long = `${"x".repeat(maximumLineLength - 1)}😀${"y".repeat(70_000)}`;
  const expected = [
    `limit:${"x".repeat(maximumLineLength - 1)}`,
    `limit:😀${"y".repeat(maximumLineLength - 2)}`,
    `newline:${"y".repeat(70_000 - maximumLineLength + 2)}`,
  ];
  for (const size of [long.length, 4_096, 1_000]) {
    const { assembled, shown } = assembler();
    for (const part of Array.from(
      { length: Math.ceil(long.length / size) },
      (_, index) => long.slice(index * size, (index + 1) * size),
    ))
      assembled.push(part);
    assembled.push("\n");
    equal(shown(), expected, `pieces of ${size}`);
  }
});

test("a line of exactly the limit is not cut", () => {
  const { assembled, shown } = assembler();
  const text = "z".repeat(maximumLineLength);
  assembled.push(text);
  equal(assembled.tail.text, text);
  assembled.push("\n");
  equal(shown(), [`newline:${text}`]);
});

/** Server bytes through the whole filter chain, into lines. */
function receive(pieces: Iterable<string>): Line[] {
  const { lines, assembled } = assembler();
  const ignore = () => undefined;
  const protocol = new TelnetProtocol({
    text: (text) => {
      assembled.push(text);
    },
    control: (sequence, isWhole) => {
      assembled.control(sequence, isWhole);
    },
    prompt: ignore,
    option: ignore,
    report: ignore,
    reply: ignore,
    diagnostic: ignore,
  });
  const encoder = new TextEncoder();
  for (const piece of pieces) protocol.receive(encoder.encode(piece));
  protocol.end();
  assembled.close();
  return lines;
}

test("a line has plain text, its styles and every sequence in place", () => {
  const sent =
    "\r\u001b[K\u001b[1;32mNorth\u001b[0m Road\u001b]0;t\u0007!\r\r\n" +
    "\u001b[4mto\u001b[9";
  const [first, second] = receive([sent]);
  equal(first?.content, {
    text: "North Road!",
    spans: [{ start: 0, end: 5, style: { bold: true, foreground: 2 } }],
    controls: [
      { at: 0, sequence: "\r", meaning: "return" },
      { at: 0, sequence: "\u001b[K", meaning: "unknown" },
      { at: 0, sequence: "\u001b[1;32m", meaning: "style" },
      { at: 5, sequence: "\u001b[0m", meaning: "style" },
      { at: 10, sequence: "\u001b]0;t\u0007", meaning: "unknown" },
      { at: 11, sequence: "\r", meaning: "return" },
    ],
  });
  equal(second?.content, {
    text: "to",
    spans: [{ start: 0, end: 2, style: { underline: "single" } }],
    controls: [
      { at: 0, sequence: "\u001b[4m", meaning: "style" },
      { at: 2, sequence: "\u001b[9", meaning: "broken" },
    ],
  });
});

test("a style carries over to later lines", () => {
  const lines = receive(["\u001b[31mred\nstill\n\n\u001b[39mplain\n"]);
  const red = { foreground: 1 };
  equal(
    lines.map(({ content }) => content.spans ?? []),
    [
      [{ start: 0, end: 3, style: red }],
      [{ start: 0, end: 5, style: red }],
      [],
      [],
    ],
  );
});

test("the exact lines can be rebuilt, however they were divided", () => {
  const parts = [
    ...Array.from("ab é😀\r\r\n"),
    "\r\n",
    "\n\r",
    "\u001b",
    "\u001b[",
    "\u001b[31m",
    "\u001b[0m",
    "\u001b[38;5;200;1m",
    "\u001b[99;1m",
    "\u001b[K",
    "\u001b]0;title\u0007",
    "\u001b]0;title",
    "\u001b\\",
  ];
  let state = 7;
  const random = (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % below;
  };
  for (let round = 0; round < 1_000; round++) {
    let sent = "";
    for (let count = random(30); count >= 0; count--)
      sent += parts[random(parts.length)] ?? "";
    // A final CR alone is not a line, so end with something that is.
    sent += ".";
    const whole = receive([sent]);
    equal(
      whole.map(({ content }) => originalText(content)).join("\n"),
      sent.replaceAll("\r\n", "\n"),
      `round ${round}`,
    );
    equal(receive(Array.from(sent)), whole, `round ${round}, one at a time`);
  }
});

test("a line with too much markup is cut", () => {
  const { assembled, lines } = assembler();
  const sent = "x\u001b[31my\u001b[32m".repeat(3_000);
  for (const [index, part] of sent.split("\u001b").entries()) {
    if (index > 0) assembled.control(`\u001b${part.slice(0, 4)}`, true);
    assembled.push(index > 0 ? part.slice(4) : part);
  }
  assembled.close();
  equal(lines.length > 1, true);
  equal(lines[0]?.ending, "limit");
  equal(lines.map(({ content }) => originalText(content)).join(""), sent);
  for (const { content } of lines)
    equal((content.controls?.length ?? 0) * 16 < maximumLineMarkup, true);
});

/** The style after these sequences, with "?" if any was not understood. */
function styleOf(...parameters: string[]): unknown {
  let style = plain;
  let mark = "";
  for (const it of parameters) {
    const applied = applySequence(style, `\u001b[${it}m`);
    style = applied.style;
    if (!applied.understood) mark = "?";
  }
  return mark === "" ? style : [style, mark];
}

test("the usual style codes are understood", () => {
  equal(styleOf("1;2;3;4;5;7;8;9"), {
    bold: true,
    faint: true,
    italic: true,
    underline: "single",
    blink: true,
    inverse: true,
    hidden: true,
    strike: true,
  });
  equal(styleOf("1;2;3;4;5;7;8;9", "22;23;24;25;27;28;29"), {});
  equal(styleOf("1;31;42", ""), {}, "an empty code resets");
  equal(styleOf("1;31;;4"), { underline: "single" });
  equal(styleOf("31;42"), { foreground: 1, background: 2 });
  equal(styleOf("97;100"), { foreground: 15, background: 8 });
  equal(styleOf("1;31;42", "39;49"), { bold: true });
  equal(styleOf("21"), { underline: "double" });
  equal(styleOf("4:3"), { underline: "curly" });
  equal(styleOf("4", "4:0"), {});
});

test("extended colors take their operands with them", () => {
  equal(styleOf("38;5;208;1"), { bold: true, foreground: 208 });
  equal(styleOf("48;2;255;135;0;4"), {
    underline: "single",
    background: "#ff8700",
  });
  equal(styleOf("38:5:208"), { foreground: 208 });
  equal(styleOf("38:2:1:2:3"), { foreground: "#010203" });
  equal(styleOf("38:2::1:2:3;1"), { bold: true, foreground: "#010203" });
  // Wrong operands are not mistaken for codes.
  equal(styleOf("31", "38;5;999;1"), [{ bold: true, foreground: 1 }, "?"]);
  equal(styleOf("38;2;1;2"), [{}, "?"]);
  equal(styleOf("38;9;1;4"), [{}, "?"]);
  equal(styleOf("38"), [{}, "?"]);
  equal(styleOf("58;5;4;3"), [{ italic: true }, "?"]);
});

test("codes that are not understood are noted and harm nothing", () => {
  equal(styleOf("1;73;3"), [{ bold: true, italic: true }, "?"]);
  equal(styleOf("1;99999999999;3"), [{ bold: true, italic: true }, "?"]);
  for (const sequence of ["\u001b[>4;2m", "\u001b[?1m", "\u001b[2K", "\u001b7"])
    equal(applySequence(plain, sequence), { style: {}, understood: false });
});

await runSuite();
