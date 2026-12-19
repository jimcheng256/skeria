import { graphemeSegments } from "unicode-segmenter/grapheme";

/*
 * Stands in for Intl.Segmenter, which txiki.js does not have. Pi TUI uses only
 * segment(), and goes through the result with for...of or spread.
 */

/** A run of letters, digits and marks, one space or line break, or any other character. */
const wordPattern =
  /[\p{L}\p{N}\p{M}_]+(?:['’.][\p{L}\p{N}\p{M}_]+)*|\s|\P{L}/gu;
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
