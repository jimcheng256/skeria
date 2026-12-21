import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { summarizeHistory, type InspectionReport } from "../src/cli/inspect.ts";
import type { SessionEvent } from "../src/session/event.ts";
import type { HistoryItem } from "../src/storage/store.ts";
import { world } from "./world.ts";

const session = "01a28f70-ba77-7243-9756-9e5906209225";
const time = "2026-01-01T00:00:00.000Z";
const header = { v: 1, session, time, generation: 1 } as const;
const styled = {
  ...header,
  seq: 1,
  kind: "line",
  ending: "ga",
  text: "é🧭",
  spans: [{ start: 0, end: 3, style: { bold: true } }],
  controls: [{ at: 0, sequence: "\u001b[1m", meaning: "style" }],
} satisfies SessionEvent;

test("inspect counts all gap ranges and bounds sequence examples", async () => {
  function* history(): Generator<HistoryItem> {
    yield { type: "event", event: styled };
    for (let seq = 2; seq <= 13; seq++)
      yield { type: "gap", from: seq, to: seq, reason: "damaged" };
    for (let seq = 14; seq <= 29; seq++)
      yield { type: "event", event: { ...styled, seq } };
    yield {
      type: "event",
      event: { ...styled, seq: 30, text: "a".repeat(1_001) },
    };
  }
  const { coverage, lines, storage } = await summarizeHistory(
    session,
    history(),
  );
  assert.deepEqual(coverage.gaps.damaged, { ranges: 12, missing: 12 });
  assert.equal(coverage.gapExamples.length, 10);
  assert.equal(coverage.omittedGapExamples, 2);
  assert.equal(lines.textBytes, 17 * 6 + 1_001);
  assert.equal(lines.spans, 18);
  assert.equal(lines.controls.style, 18);
  assert.equal(lines.endings.ga, 18);
  assert.equal(lines.lengths[1]?.count, 17);
  assert.equal(lines.lengths.at(-1)?.count, 1);
  assert.equal(lines.longest.length, 10);
  assert.deepEqual(lines.longest.slice(0, 2), [
    { seq: 30, codePoints: 1_001 },
    { seq: 1, codePoints: 2 },
  ]);
  assert.equal(storage.byKind.line.count, 18);
});

test("inspect uses the saved history reader and reports empty, gapped and partial history", async (t) => {
  const { root, ok, run } = await world(t);
  const history = join(root, "other-history");
  const directory = join(history, session);
  await mkdir(directory, { recursive: true });
  const file = join(directory, "000000000001.jsonl");
  const first =
    JSON.stringify({
      format: "skeria-history",
      v: 1,
      session,
      name: "fixture",
      started: time,
    }) + "\n";
  const args = ["inspect", session.slice(-8), "--history", history];
  await writeFile(file, first);
  const empty = JSON.parse(await ok(...args, "--json")) as InspectionReport;
  assert.equal(empty.coverage.lastSeq, null);
  assert.equal(empty.coverage.events, 0);
  assert.equal(empty.storage.storedBytes, Buffer.byteLength(first));

  const finalLine = {
    ...header,
    seq: 5,
    kind: "line",
    ending: "newline",
    text: "",
  };
  const text =
    first +
    [styled, { session, kind: "gap", from: 2, to: 3 }]
      .map((record) => JSON.stringify(record) + "\n")
      .join("") +
    "broken record\n" +
    JSON.stringify(finalLine) +
    "\n{";
  await writeFile(file, text);
  const report = JSON.parse(await ok(...args, "--json")) as InspectionReport;
  assert.equal(report.v, 1);
  assert.equal(report.session, session);
  assert.equal(report.coverage.firstSeq, 1);
  assert.equal(report.coverage.lastSeq, 6);
  assert.equal(report.coverage.events, 2);
  assert.deepEqual(report.coverage.gapExamples, [
    { type: "gap", from: 2, to: 3, reason: "not-recorded" },
    { type: "gap", from: 4, to: 4, reason: "damaged" },
    { type: "gap", from: 6, to: 6, reason: "truncated" },
  ]);
  assert.equal(report.lines.lengths[0]?.count, 1);
  assert.equal(report.lines.textBytes, 6);
  assert.equal(report.storage.storedBytes, Buffer.byteLength(text));
  assert.equal(
    report.storage.serializedBytes,
    Buffer.byteLength(JSON.stringify(styled) + JSON.stringify(finalLine)),
  );
  assert.match(await ok(...args), /sequence 1: 2\n/);
  assert.match(await ok(...args), /No close observed/);
  const missing = await run("inspect", "unknown", "--history", history);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /no saved session unknown/);
});
