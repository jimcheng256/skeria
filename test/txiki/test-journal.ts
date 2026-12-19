import type { SessionEvent } from "../../src/session/event.ts";
import { MemoryJournal } from "../../src/session/journal.ts";
import { equal, runSuite, test } from "./suite.ts";

const event = (seq: number, text = "x"): SessionEvent => ({
  v: 1,
  session: "test",
  seq,
  time: "2026-01-01T00:00:00.000Z",
  generation: 1,
  kind: "line",
  text,
  ending: "newline",
});

function filled(count: number, maximumBytes?: number): MemoryJournal {
  const journal = new MemoryJournal(maximumBytes);
  for (let seq = 1; seq <= count; seq++) journal.append(event(seq));
  return journal;
}

/** Such as "3", or "1-2 missing" for a gap. */
const read = (journal: MemoryJournal, after: number, through?: number) =>
  Array.from(journal.replay(after, through), (item) =>
    item.type === "event"
      ? `${item.event.seq}`
      : `${item.from}-${item.to} missing`,
  );

function failure(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  return "no error";
}

/** Room for exactly four one-character events. */
const four = 4 * (256 + 2);

test("a cursor returns everything after it", () => {
  const journal = filled(4);
  equal(read(journal, 0), ["1", "2", "3", "4"]);
  equal(read(journal, 2), ["3", "4"]);
  equal(read(journal, 4), []);
  equal(read(journal, 1, 3), ["2", "3"]);
  equal(read(journal, 3, 99), ["4"]);
});

test("an empty journal replays nothing", () => {
  const journal = new MemoryJournal();
  equal([journal.earliest, journal.latest], [1, 0]);
  equal(read(journal, 0), []);
});

test("a cursor from the future or of the wrong type is refused", () => {
  const journal = filled(4);
  for (const after of [5, -1, 1.5, Number.NaN])
    equal(
      failure(() => journal.replay(after)),
      `no position ${after}; the latest is 4`,
    );
});

test("a skipped or repeated sequence number is refused", () => {
  const journal = filled(4);
  equal(
    failure(() => {
      journal.append(event(6));
    }),
    "expected event 5, got 6",
  );
  equal(
    failure(() => {
      journal.append(event(4));
    }),
    "expected event 5, got 4",
  );
  equal(journal.latest, 4);
});

test("dropped events appear as one gap", () => {
  const journal = filled(10, four);
  equal([journal.earliest, journal.latest], [7, 10]);
  equal(read(journal, 0), ["1-6 missing", "7", "8", "9", "10"]);
  equal(read(journal, 5), ["6-6 missing", "7", "8", "9", "10"]);
  equal(read(journal, 6), ["7", "8", "9", "10"]);
  equal(read(journal, 0, 3), ["1-3 missing"]);
});

test("a replay ends where it began, and reports events lost meanwhile", () => {
  const journal = filled(4, four);
  const replay = journal.replay(0);
  const first = replay.next();
  equal(!first.done && first.value.type, "event");
  for (let seq = 5; seq <= 7; seq++) journal.append(event(seq));
  const rest = Array.from(replay, (item) =>
    item.type === "event" ? item.event.seq : [item.from, item.to],
  );
  equal(rest, [[2, 3], 4]);
});

test("an event over the limit is kept alone", () => {
  const journal = filled(4, four);
  journal.append(event(5, "y".repeat(10_000)));
  equal([journal.earliest, journal.latest], [5, 5]);
  journal.append(event(6));
  equal([journal.earliest, journal.latest], [6, 6]);
});

test("long use stays within the limit and keeps the order", () => {
  const journal = filled(20_000, 100 * (256 + 2));
  equal([journal.earliest, journal.latest], [19_901, 20_000]);
  const numbers = Array.from(
    { length: 100 },
    (_, index) => `${19_901 + index}`,
  );
  equal(read(journal, 19_900), numbers);
});

await runSuite();
