import {
  LineAssembler,
  maximumLineLength,
  type Line,
} from "../../src/session/lines.ts";
import { equal, runSuite, test } from "./suite.ts";

function assembler() {
  const lines: Line[] = [];
  const clock = { now: 0 };
  const assembled = new LineAssembler(
    () => clock.now,
    (line) => lines.push(line),
  );
  /** Such as "newline:text". */
  const shown = () => lines.map(({ ending, text }) => `${ending}:${text}`);
  return { lines, clock, assembled, shown };
}

test("only text after the last newline stays in the tail", () => {
  const { assembled, shown } = assembler();
  assembled.push("one\ntwo\n\nthr");
  equal(shown(), ["newline:one", "newline:two", "newline:"]);
  equal(assembled.tail, "thr");
  assembled.push("ee");
  equal(shown().length, 3, "the tail is not a line");
  assembled.push("\n");
  equal(shown().at(-1), "newline:three");
  equal(assembled.tail, "");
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
  equal(assembled.tail, "");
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
    lines.map(({ text, started }) => [text, started]),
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
  equal(assembled.tail, text);
  assembled.push("\n");
  equal(shown(), [`newline:${text}`]);
});

await runSuite();
