import { Segmenter } from "../../src/tui/segmenter.ts";
import { equal, runSuite, test } from "./suite.ts";

const cut = (text: string, granularity: "grapheme" | "word") =>
  Array.from(
    new Segmenter("en", { granularity }).segment(text),
    ({ segment }) => segment,
  );

test("graphemes stay whole", () => {
  for (const whole of ["e\u0301", "👩‍👩‍👧", "👋🏽", "🇨🇦", "❤️", "1️⃣", "각", "\r\n"])
    equal(cut(`a${whole}b`, "grapheme"), ["a", whole, "b"]);
  equal(cut("", "grapheme"), []);
});

test("a lone surrogate is kept", () => {
  const text = "\ud83d alone \udc4b";
  equal(cut(text, "grapheme").join(""), text);
  equal(cut(text, "word").join(""), text);
});

test("words are divided as players expect", () => {
  equal(cut("get all.coin 2.orc", "word"), [
    "get",
    " ",
    "all.coin",
    " ",
    "2",
    ".",
    "orc",
  ]);
  equal(cut("don't pay 1,000", "word"), ["don't", " ", "pay", " ", "1,000"]);
  equal(cut("north-east", "word"), ["north", "-", "east"]);
});

test("each segment says where it begins and whether it is a word", () => {
  const found = Array.from(
    new Segmenter("en", { granularity: "word" }).segment("go, x"),
    ({ index, isWordLike }) => [index, isWordLike],
  );
  equal(found, [
    [0, true],
    [2, false],
    [3, false],
    [4, true],
  ]);
});

await runSuite();
