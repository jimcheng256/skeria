import { EscapeFilter, maximumEscapeLength } from "../../src/telnet/escapes.ts";
import { NewlineFilter } from "../../src/telnet/newlines.ts";
import { Utf8Filter } from "../../src/telnet/utf8.ts";
import { equal, runSuite, test } from "./suite.ts";

// test/utf8.test.ts compares the UTF-8 filter with the standard in full.

/** What each single byte releases, then what the end releases. */
function bytewise(bytes: Iterable<number>): string[] {
  const filter = new Utf8Filter();
  const released = Array.from(bytes, (byte) =>
    filter.push(new Uint8Array([byte])),
  );
  return [...released, filter.end()];
}

test("a code point is released by its last byte and never sooner", () => {
  // The first and last code point of each length, and around the surrogates.
  for (const point of [
    0x00, 0x7f, 0x80, 0x7ff, 0x800, 0xfff, 0x1000, 0xd7ff, 0xe000, 0xfeff,
    0xffff, 0x10000, 0x3ffff, 0x40000, 0xfffff, 0x100000, 0x10ffff,
  ]) {
    const character = String.fromCodePoint(point);
    const bytes = new TextEncoder().encode(character);
    const waiting = Array.from({ length: bytes.length - 1 }, () => "");
    equal(bytewise(bytes), [...waiting, character, ""], point.toString(16));
  }
});

test("a complete character at the end of a read does not wait", () => {
  const filter = new Utf8Filter();
  equal(filter.push(new TextEncoder().encode("né😀")), "né😀");
  equal(filter.isHolding, false);
  equal(filter.push(new Uint8Array([0x61, 0xf0, 0x9f])), "a");
  equal(filter.isHolding, true);
  equal(filter.push(new Uint8Array()), "");
  equal(filter.push(new Uint8Array([0x98, 0x80, 0xc3])), "😀");
  equal(filter.end(), "\ufffd");
  equal(filter.isHolding, false);
  equal(filter.end(), "");
});

test("impossible bytes are replaced at once", () => {
  const bad = "\ufffd";
  equal(bytewise([0x80]), [bad, ""]);
  equal(bytewise([0xc0, 0xaf]), [bad, bad, ""], "overlong");
  equal(bytewise([0xe0, 0x80]), ["", bad + bad, ""], "overlong");
  equal(bytewise([0xed, 0xa0]), ["", bad + bad, ""], "surrogate");
  equal(bytewise([0xf4, 0x90]), ["", bad + bad, ""], "past Unicode");
  equal(bytewise([0xf5]), [bad, ""]);
  // The byte that interrupts a character is not lost with it.
  equal(bytewise([0xe2, 0x82, 0x41]), ["", "", `${bad}A`, ""]);
  equal(bytewise([0xe2, 0xc3, 0xa9]), ["", bad, "é", ""]);
  equal(bytewise([0xe2, 0x82, 0xc3, 0xa9]), ["", "", bad, "é", ""]);
});

test("only a final CR waits for the next character", () => {
  const filter = new NewlineFilter();
  equal(filter.push("a\r\nb\r\0c\rd\ne\r"), "a\nb\rc\rd\ne");
  equal(filter.push(""), "", "nothing arrived, so it still waits");
  equal(filter.push("\n"), "\n");
  equal(filter.push("\r"), "");
  equal(filter.push("\r"), "\r");
  equal(filter.push("\0"), "\r");
  equal(filter.push("\r"), "");
  equal(filter.end(), "\r");
  equal(filter.end(), "");
});

/** Text as it is released, with broken sequences marked. */
function escapes(...pieces: string[]): string[] {
  const released: string[] = [];
  const filter = new EscapeFilter({
    text: (text) => released.push(text),
    control: (sequence, isWhole) =>
      released.push(isWhole ? sequence : `broken ${sequence.slice(1)}`),
  });
  for (const piece of pieces) filter.push(piece);
  filter.end();
  equal(filter.isHolding, false);
  return released;
}

test("an escape sequence is released only when whole", () => {
  for (const sequence of [
    "\u001b[1;38;5;208m",
    "\u001b[m",
    "\u001b(B",
    "\u001b7",
    "\u001b]0;a title\u0007",
    "\u001b]8;;http://example.test\u001b\\",
    "\u001bPq\u001b\\",
  ]) {
    equal(
      escapes(...Array.from(sequence)),
      [sequence],
      "one character at a time",
    );
    for (let at = 1; at < sequence.length; at++)
      equal(escapes(`a${sequence.slice(0, at)}`, `${sequence.slice(at)}b`), [
        "a",
        sequence,
        "b",
      ]);
  }
});

test("a broken escape sequence hides nothing after it", () => {
  equal(escapes("\u001b[1\nnext"), ["broken [1", "\nnext"]);
  equal(escapes("\u001b]0;title\r\nnext"), ["broken ]0;title", "\r\nnext"]);
  equal(escapes("\u001b[1\u001b[2mx"), ["broken [1", "\u001b[2m", "x"]);
  equal(escapes("\u001b]0;t\u001b[2mx"), ["broken ]0;t", "\u001b[2m", "x"]);
  equal(escapes("\u001b\u001b[2mx"), ["broken ", "\u001b[2m", "x"]);
  equal(escapes("\u001bé"), ["broken ", "é"]);
  equal(escapes("a\u001b"), ["a", "broken "]);
  equal(escapes("\u001b]0;t\u001b"), ["broken ]0;t", "broken "]);
  const long = `\u001b]${"x".repeat(maximumEscapeLength)}`;
  const [broken, rest] = escapes(`${long}\nnext`);
  equal(broken?.length, maximumEscapeLength - 1 + "broken ".length);
  equal(rest, "xx\nnext");
});

await runSuite();
