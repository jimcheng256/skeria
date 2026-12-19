/* How long dividing, measuring and wrapping take on lines of several kinds. */
import "./setup.ts";
import {
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui/dist/utils.js";

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const words = new Intl.Segmenter("en", { granularity: "word" });
const count = (found: Iterable<unknown>) => [...found].length;
const kinds = {
  plain: "The road runs north between low stone walls. ",
  accents: "Café façade naïve Ünïcode wörds çà et là. ",
  wide: "市場の広場から北へ行くと古い門がある。",
  emoji: "👩‍👩‍👧 👋🏽 🇨🇦 ❤️ ",
  colored: "\u001b[38;2;10;200;30mgreen\u001b[0m and \u001b[1mbold\u001b[0m ",
};
const jobs: Record<string, (text: string) => unknown> = {
  graphemes: (text) => count(graphemes.segment(text)),
  words: (text) => count(words.segment(text)),
  width: visibleWidth,
  wrap: (text) => wrapTextWithAnsi(text, 100),
};
for (const length of [100, 10_000])
  for (const [kind, sample] of Object.entries(kinds)) {
    const row = [String(length).padStart(6), kind.padEnd(8)];
    for (const [job, run] of Object.entries(jobs)) {
      const times: number[] = [];
      const repeats = length > 1_000 ? 1 : 50;
      for (let round = 0; round < 9; round++) {
        // A different text each time, because Pi TUI remembers widths.
        const texts = Array.from({ length: repeats }, (_, index) =>
          `${round}.${index} ${sample.repeat(Math.ceil(length / sample.length))}`.slice(
            0,
            length,
          ),
        );
        const started = performance.now();
        for (const text of texts) run(text);
        times.push((performance.now() - started) / repeats);
      }
      times.sort((a, b) => a - b);
      row.push(`${job} ${(times[4] ?? 0).toFixed(3)}`);
    }
    console.log(row.join("  "));
  }
