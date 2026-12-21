import type { Control } from "../session/styled-text.ts";
import { eventKinds } from "../service/messages.ts";
import type { Gap, HistoryItem } from "../storage/store.ts";

const exampleLimit = 10;
const lengthLimits = [0, 40, 80, 100, 200, 1_000];
const encoder = new TextEncoder();

const bytes = (text: string) => encoder.encode(text).length;
const jsonBytes = (value: unknown) => bytes(JSON.stringify(value));

function count<K extends string>(
  counts: Record<K | "other", number>,
  key: K | undefined,
): void {
  counts[key !== undefined && Object.hasOwn(counts, key) ? key : "other"]++;
}

/** Summarize the ordered records exposed by the history reader. */
export async function summarizeHistory(
  session: string,
  items: AsyncIterable<HistoryItem> | Iterable<HistoryItem>,
) {
  const coverage = {
    firstSeq: null as number | null,
    lastSeq: null as number | null,
    events: 0,
    connectionOpens: 0,
    connectionCloses: 0,
    gaps: {
      "not-recorded": { ranges: 0, missing: 0 },
      damaged: { ranges: 0, missing: 0 },
      truncated: { ranges: 0, missing: 0 },
    },
    gapExamples: [] as Gap[],
    omittedGapExamples: 0,
  };
  const byKind = Object.fromEntries(
    [...eventKinds, "other" as const].map((kind) => [
      kind,
      { count: 0, serializedBytes: 0 },
    ]),
  ) as Record<
    (typeof eventKinds)[number] | "other",
    {
      count: number;
      serializedBytes: number;
    }
  >;
  const lines = {
    endings: {
      newline: 0,
      ga: 0,
      eor: 0,
      committed: 0,
      closed: 0,
      limit: 0,
      other: 0,
    },
    missingText: 0,
    textBytes: 0,
    spanArrayBytes: 0,
    controlArrayBytes: 0,
    spans: 0,
    linesWithSpans: 0,
    controls: { style: 0, return: 0, unknown: 0, broken: 0, other: 0 },
    lengths: [...lengthLimits, null].map((maxCodePoints) => ({
      maxCodePoints,
      count: 0,
    })),
    longest: [] as { seq: number; codePoints: number }[],
  };
  let serializedBytes = 0;

  for await (const item of items) {
    if (item.type === "gap") {
      coverage.firstSeq ??= item.from;
      coverage.lastSeq = item.to;
      const totals = coverage.gaps[item.reason];
      totals.ranges++;
      totals.missing += item.to - item.from + 1;
      if (coverage.gapExamples.length < exampleLimit)
        coverage.gapExamples.push(item);
      else coverage.omittedGapExamples++;
      continue;
    }

    const { event } = item;
    coverage.firstSeq ??= event.seq;
    coverage.lastSeq = event.seq;
    coverage.events++;
    const size = jsonBytes(event);
    serializedBytes += size;
    const totals =
      byKind[Object.hasOwn(byKind, event.kind) ? event.kind : "other"];
    totals.count++;
    totals.serializedBytes += size;

    if (event.kind === "connection") {
      if (event.state === "open") coverage.connectionOpens++;
      if (event.state === "closed") coverage.connectionCloses++;
    }
    if (event.kind !== "line") continue;

    count(lines.endings, event.ending);
    if (Array.isArray(event.spans)) {
      lines.spanArrayBytes += jsonBytes(event.spans);
      lines.spans += event.spans.length;
      if (event.spans.length > 0) lines.linesWithSpans++;
    }
    if (Array.isArray(event.controls)) {
      lines.controlArrayBytes += jsonBytes(event.controls);
      for (const control of event.controls as readonly (Control | null)[])
        count(lines.controls, control?.meaning);
    }
    // The reader checks the event header, so a damaged body can still arrive.
    if (typeof event.text !== "string") {
      lines.missingText++;
      continue;
    }
    lines.textBytes += bytes(event.text);
    let codePoints = 0;
    for (let at = 0; at < event.text.length; codePoints++) {
      const point = event.text.codePointAt(at) ?? 0;
      at += point > 0xffff ? 2 : 1;
    }
    const bucket = lines.lengths.find(
      ({ maxCodePoints }) =>
        maxCodePoints === null || codePoints <= maxCodePoints,
    );
    if (bucket !== undefined) bucket.count++;

    if (
      codePoints > 0 &&
      (lines.longest.length < exampleLimit ||
        codePoints > (lines.longest.at(-1)?.codePoints ?? 0))
    ) {
      lines.longest.push({ seq: event.seq, codePoints });
      lines.longest.sort(
        (a, b) => b.codePoints - a.codePoints || a.seq - b.seq,
      );
      if (lines.longest.length > exampleLimit) lines.longest.pop();
    }
  }

  return {
    v: 1,
    session,
    coverage,
    storage: { serializedBytes, byKind },
    lines,
  };
}

export type InspectionReport = Awaited<ReturnType<typeof summarizeHistory>> & {
  storage: { storedBytes: number };
};

export function formatInspection({
  session,
  coverage,
  storage,
  lines,
}: InspectionReport): string {
  const { firstSeq, lastSeq, events, connectionOpens, connectionCloses } =
    coverage;
  const result = [
    `Session ${session}`,
    `History: ${events} events; ${firstSeq === null ? "no sequence coverage" : `sequence ${firstSeq}–${lastSeq}`}`,
    `Connections: ${connectionOpens} opens, ${connectionCloses} closes observed`,
    `Storage: ${storage.storedBytes} stored bytes; ${storage.serializedBytes} bytes of serialized events`,
  ];
  if (connectionCloses === 0)
    result.push(
      "No close observed. The session may still be running or its end may be missing.",
    );
  for (const [reason, { ranges, missing }] of Object.entries(coverage.gaps))
    if (ranges > 0)
      result.push(
        `Gaps (${reason}): ${ranges} ranges, ${missing} missing events`,
      );
  for (const { from, to, reason } of coverage.gapExamples)
    result.push(`  sequence ${from}–${to} (${reason})`);
  if (coverage.omittedGapExamples > 0)
    result.push(`  ${coverage.omittedGapExamples} more gap ranges`);

  result.push("", "Events by kind");
  for (const [kind, { count, serializedBytes }] of Object.entries(
    storage.byKind,
  ))
    if (count > 0)
      result.push(`  ${kind}: ${count}, ${serializedBytes} serialized bytes`);

  result.push(
    "",
    "Lines",
    `  UTF-8 text: ${lines.textBytes} bytes`,
    `  Serialized arrays: ${lines.spanArrayBytes} span bytes, ${lines.controlArrayBytes} control bytes`,
    `  Spans: ${lines.spans} across ${lines.linesWithSpans} lines`,
  );
  if (lines.missingText > 0)
    result.push(`  Lines missing text: ${lines.missingText}`);
  for (const [ending, count] of Object.entries(lines.endings))
    if (count > 0) result.push(`  Ending ${ending}: ${count}`);
  for (const [meaning, count] of Object.entries(lines.controls))
    if (count > 0) result.push(`  Control ${meaning}: ${count}`);
  result.push("  Lengths in Unicode code points");
  let min = 0;
  for (const { maxCodePoints, count } of lines.lengths) {
    const range =
      maxCodePoints === null
        ? `${min}+`
        : min === maxCodePoints
          ? `${min}`
          : `${min}–${maxCodePoints}`;
    result.push(`    ${range}: ${count}`);
    if (maxCodePoints !== null) min = maxCodePoints + 1;
  }
  if (lines.longest.length > 0) result.push("  Longest lines");
  for (const { seq, codePoints } of lines.longest)
    result.push(`    sequence ${seq}: ${codePoints}`);
  return result.join("\n") + "\n";
}
