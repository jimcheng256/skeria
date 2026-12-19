/*
 * Prints how text is divided, one JSON line for each. Run it in both runtimes
 * and compare. In Node it can also use the real Intl.Segmenter, with "native".
 *
 * The parts are "cases", "joins" for every code point beside others, and
 * "widths" for every code point by itself. The last two are slow.
 */
import "./setup.ts";
import {
  findWordBackward,
  findWordForward,
} from "@earendil-works/pi-tui/dist/word-navigation.js";
import { visibleWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { Segmenter } from "./segmenter.ts";

const scope = globalThis as unknown as Record<string, unknown>;
const txiki = scope["tjs"] as
  { args: string[]; readFile(path: string): Promise<Uint8Array> } | undefined;
const args = txiki?.args ?? process.argv;
const [mode = "ours", part = "cases", testFile = ""] = args.slice(-3);
const bytes =
  txiki === undefined
    ? process.getBuiltinModule("node:fs").readFileSync(testFile)
    : await txiki.readFile(testFile);

const Chosen = mode === "native" ? Intl.Segmenter : Segmenter;
const graphemes = new Chosen("en", { granularity: "grapheme" });
const words = new Chosen("en", { granularity: "word" });

/** Each line is like "÷ 0061 × 0308 ÷", where ÷ allows a break. */
const official = new TextDecoder()
  .decode(bytes)
  .split("\n")
  .filter((line) => line.startsWith("÷"))
  .map((line) => {
    const parts = (line.split("#")[0] ?? "").trim().split("÷").slice(1, -1);
    return parts.map((part) =>
      part
        .split("×")
        .map((code) => String.fromCodePoint(Number.parseInt(code, 16)))
        .join(""),
    );
  });

export const lines = [
  "Café Square, with a naïve façade.",
  "Cafe\u0301 Square, written with combining accents",
  "┌──────┬─────┐ ╔═╗ ░▒▓█ ├┤",
  "市場の広場 — 北へ行く",
  "한국어 각 ᄀᆞᇂ",
  "👩‍👩‍👧 👋🏽 🧑🏿‍🚀 ❤️ ☺ ☺️ 1️⃣ 🏴󠁧󠁢󠁥󠁮󠁧󠁿",
  "🇨🇦🇫🇷 🇨🇦🇫 🇨",
  "नमस्ते क्षत्रिय ไทย ทดสอบ",
  "Z͑ͫ̓ͪ̂ͫ̽͏̴̙̤̞͉͚̯̞̠͍A̴̵̜̰͔ͫ͗͢",
  "\ud83d alone \udc4b reversed \udc4b\ud83d",
  "tab\tand\u00a0no-break\u200bzero-width\u200dspaces\ufeff",
  "a\r\nb\nc\rd",
  "\ufffd\ufffd damaged \u0000 text \u001b[32mgreen\u001b[0m",
  "x".repeat(300),
  "",
];

const commands = [
  "get sword from corpse",
  "don't touch the orc's axe",
  'say "hi there," she said',
  "north-east",
  "cast 'magic missile' at 2.orc",
  "get all.coin 3.bag",
  "tell bob meet me @ 10:30, ok?",
  "n;n;e;open door",
  "/alias gs get sword",
  "http://example.com/a_b?c=1&d=2",
  "1,000.50 gold",
  "it’s snake_case and camelCase",
  "  spaced   out  ",
  "éàü Ünïcode wörds",
  "cost: $5 (or 50%)",
  "市場へ行く",
  "한국어 단어",
  "👋🏽 wave :-) ...",
  "rock'n'roll a.b.c e.g. U.S.A.",
  "x2 hp:120/200 sp:80",
];

const print = (value: unknown) => {
  output.push(JSON.stringify(value));
};
const output: string[] = [];
const cut = (text: string) =>
  [...graphemes.segment(text)].map(({ segment }) => segment);

if (part === "cases") {
  for (const [index, wanted] of official.entries()) {
    const text = wanted.join("");
    const found = cut(text);
    const right = JSON.stringify(found) === JSON.stringify(wanted);
    print({ official: index, found, right, width: visibleWidth(text) });
  }
  for (const text of lines)
    print({ line: text, found: cut(text), width: visibleWidth(text) });

  // Random strings of the code points that the official tests find difficult.
  const pool = [...new Set(official.flat().join("") + lines.join(""))];
  let seed = 12_345;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * below);
  };
  for (let count = 0; count < 20_000; count++) {
    let text = "";
    for (let left = 1 + random(10); left > 0; left--)
      text += pool[random(pool.length)] ?? "";
    print({ random: text, found: cut(text), width: visibleWidth(text) });
  }

  for (const command of commands) {
    const segment = (text: string) => words.segment(text);
    const back = new Set<number>();
    const forward = new Set<number>();
    for (let at = 0; at <= command.length; at++) {
      back.add(findWordBackward(command, at, { segment }));
      forward.add(findWordForward(command, at, { segment }));
    }
    print({
      command,
      found: [...words.segment(command)].map(({ segment: text, isWordLike }) =>
        isWordLike === true ? text : [text],
      ),
      back: [...back],
      forward: [...forward],
    });
  }
} else {
  for (let start = 0; start < 0x110000; start += 0x400) {
    let hash = 0;
    const add = (value: number) => {
      hash = (hash * 31 + value) | 0;
    };
    for (let code = start; code < start + 0x400; code++) {
      const one = String.fromCodePoint(code);
      if (part === "widths") add(visibleWidth(one));
      else
        for (const text of [
          `a${one}a`,
          `👩\u200d${one}👩`,
          `${one}🇨${one}`,
          `क्${one}क`,
          `\u1100${one}\u11a8`,
        ]) {
          for (const { length } of cut(text)) add(length);
          add(-1);
        }
    }
    print({ [part]: start.toString(16), hash });
  }
}
console.log(output.join("\n"));
