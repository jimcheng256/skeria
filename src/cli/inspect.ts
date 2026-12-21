import type { Control } from "../session/styled-text.ts";
import { eventKinds } from "../service/messages.ts";
import type { Gap, HistoryItem } from "../storage/store.ts";

import { InspectionSignals } from "./inspect-signals.ts";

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
  const signals = new InspectionSignals();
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
    spanCounts: { zero: 0, oneToFive: 0, sixToTwenty: 0, overTwenty: 0 },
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
      signals.gap();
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
    const textBytes =
      event.kind === "line" && typeof event.text === "string"
        ? bytes(event.text)
        : undefined;
    signals.event(event, textBytes);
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
    const spanCount = Array.isArray(event.spans) ? event.spans.length : 0;
    if (spanCount === 0) lines.spanCounts.zero++;
    else if (spanCount <= 5) lines.spanCounts.oneToFive++;
    else if (spanCount <= 20) lines.spanCounts.sixToTwenty++;
    else lines.spanCounts.overTwenty++;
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
    lines.textBytes += textBytes ?? 0;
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
    ...signals.report(),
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
  telnet,
  gmcp,
  clients,
  commands,
  workload,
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
    `  Lines by span count: ${lines.spanCounts.zero} with 0, ${lines.spanCounts.oneToFive} with 1–5, ${lines.spanCounts.sixToTwenty} with 6–20, ${lines.spanCounts.overTwenty} with 21+`,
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
  result.push("", "Telnet");
  for (const option of telnet.options)
    result.push(
      `  ${option.side} option ${option.option}: ${option.enabled} on, ${option.disabled} off; last ${option.last.enabled ? "on" : "off"} at sequence ${option.last.seq}`,
    );
  for (const { seq, side, option, enabled } of telnet.optionTransitions)
    result.push(
      `  sequence ${seq}: ${side} option ${option} ${enabled ? "on" : "off"}`,
    );
  for (const { seq, charset } of telnet.charsets)
    result.push(`  sequence ${seq}: charset ${charset}`);
  for (const { seq, columns, rows, lent } of telnet.windows)
    result.push(
      `  sequence ${seq}: ${columns}×${rows} (${lent ? "lent" : "preset"})`,
    );
  for (const [label, count] of [
    ["option events beyond the inventory", telnet.omittedOptionEvents],
    ["more option transitions", telnet.omittedOptionTransitions],
    ["more charset reports", telnet.omittedCharsets],
    ["more window reports", telnet.omittedWindows],
  ] as const)
    if (count > 0) result.push(`  ${count} ${label}`);

  result.push("", `GMCP: ${gmcp.received} received, ${gmcp.sent} sent`);
  for (const entry of gmcp.packages)
    result.push(
      `  ${entry.direction} ${JSON.stringify(entry.package)}: ${entry.count}, ${entry.dataBytes} payload bytes, ${entry.withoutData} without payload (${entry.echoOmitted} ECHO omissions); first at sequence ${entry.firstSeq}`,
    );
  if (gmcp.omittedInventoryEvents > 0)
    result.push(
      `  ${gmcp.omittedInventoryEvents} messages beyond the package inventory`,
    );
  result.push(
    "",
    `Clients: ${clients.attributed} events with origins, ${clients.unattributed} attributable events without origins`,
    `  Control: ${clients.acquisitions} acquisitions (${clients.takeovers} takeovers), ${clients.releases} releases`,
  );
  for (const origin of clients.origins)
    result.push(
      `  Client ${origin.number}: ${origin.events} events, sequences ${origin.firstSeq}–${origin.lastSeq}`,
    );
  if (clients.omittedInventoryEvents > 0)
    result.push(
      `  ${clients.omittedInventoryEvents} events beyond the client inventory`,
    );
  result.push(
    "",
    `Input: ${commands.queued} queued commands, ${commands.echoOmitted} ECHO omissions, ${commands.writeFailures} recorded write failures (input or GMCP)`,
    `  ${commands.earlierLines} first lines after input with an earlier timestamp`,
  );
  for (const { inputSeq, lineSeq } of commands.earlierLineExamples)
    result.push(`  input sequence ${inputSeq}, line sequence ${lineSeq}`);
  const more = commands.earlierLines - commands.earlierLineExamples.length;
  if (more > 0) result.push(`  ${more} more such lines`);

  result.push(
    "",
    "Workload by recorded UTC second",
    `  ${workload.countedLines} lines counted, ${workload.lateLines} skipped in earlier seconds, ${workload.invalidTimes} with invalid timestamps`,
  );
  for (const [label, bucket] of [
    ["Most lines", workload.peakLines],
    ["Most text bytes", workload.peakBytes],
  ] as const)
    if (bucket !== null)
      result.push(
        `  ${label}: ${bucket.lines} lines, ${bucket.textBytes} UTF-8 text bytes at ${new Date(bucket.second * 1_000).toISOString()}, first at sequence ${bucket.firstSeq}`,
      );
  return result.join("\n") + "\n";
}
