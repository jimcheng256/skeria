import { graphemeSegments } from "unicode-segmenter/grapheme";

/*
 * Stands in for Intl.Segmenter, which txiki.js does not have. Pi TUI uses only
 * segment(), and goes through the result with for...of or spread.
 */

/*
 * Close to the Unicode rules for words, without a dictionary, so text in
 * Chinese, Japanese or Thai is not divided. A dot or an apostrophe joins two
 * letters, and a dot or a comma joins two digits: "all.coin", "don't", "1,000",
 * but not "2.orc".
 */
const letters = String.raw`[\p{L}\p{N}\p{M}_]+`;
const betweenLetters = String.raw`(?<=\p{L}\p{M}*)['’.](?=\p{L})`;
const betweenDigits = String.raw`(?<=\p{N})['.,](?=\p{N})`;
/** Any other character, with what changes or joins it, as in emoji. */
const other = String.raw`[^](?:[\p{M}\p{Emoji_Modifier}]|\u200d\p{Extended_Pictographic})*`;
const wordPattern = new RegExp(
  `${letters}(?:(?:${betweenLetters}|${betweenDigits})${letters})*|\\s+|${other}`,
  "gu",
);
const wordLike = /[\p{L}\p{N}]/u;

function* words(input: string): Generator<Intl.SegmentData> {
  for (const { 0: segment, index } of input.matchAll(wordPattern))
    yield { segment, index, input, isWordLike: wordLike.test(segment) };
}

export class Segmenter {
  readonly #isWord: boolean;

  constructor(
    _locale?: string,
    { granularity = "grapheme" }: Intl.SegmenterOptions = {},
  ) {
    if (granularity === "sentence")
      throw new RangeError("sentences are not supported");
    this.#isWord = granularity === "word";
  }

  segment(input: string): Iterable<Intl.SegmentData> {
    return {
      [Symbol.iterator]: () =>
        this.#isWord ? words(input) : graphemeSegments(input),
    };
  }
}
