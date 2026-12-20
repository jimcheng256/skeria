import {
  HistoryBackfill,
  HistoryBackfillMode,
  maximumScrollbackEvents,
} from "../../src/tui/history-backfill.ts";
import type { Message } from "../../src/service/messages.ts";
import type { Entry } from "../../src/tui/virtual-list.ts";
import { ManualClock } from "./manual-clock.ts";
import { equal, runSuite, test } from "./suite.ts";

// Pages of the current session make room by evicting earlier sessions.

type Page = Extract<Message, { type: "history" }>;
const active = "current";

const lines = (name: string, count: number): Entry[] =>
  Array.from({ length: count }, (_, at) => ({ text: `${name} ${at}` }));

/**
 * Three earlier sessions and their dividers, of different sizes. S2 has only
 * its connected line, so that two dividers are nearly adjacent.
 */
const earlier: readonly Entry[] = [
  ...lines("s1", 3_000),
  { text: "d2" },
  ...lines("s2", 1),
  { text: "d3" },
  ...lines("s3", 2_000),
  { text: "d4" },
];
const current = maximumScrollbackEvents - 1 - earlier.length;

/** Like VirtualList: pages go in at the boundary, eviction is from the head. */
class Sections {
  readonly entries: Entry[] = [...earlier];
  section = earlier.length;

  get count() {
    return this.entries.length;
  }
  get earlierCount() {
    return this.section;
  }
  add(entry: Entry) {
    this.entries.push(entry);
  }
  prepend(page: readonly Entry[]) {
    this.entries.splice(this.section, 0, ...page);
  }
  removeOldest() {
    this.section = Math.max(0, this.section - 1);
    return this.entries.shift();
  }
}

/** The current session's live entries are numbered from `first`. */
function setUp(first: number, mode?: HistoryBackfillMode) {
  const list = new Sections();
  for (let at = 0; at < current; at++)
    list.add({ text: `s4 ${first + at}`, through: first + at });
  const requests: { id: string; before: number; limit: number }[] = [];
  const clock = new ManualClock();
  const backfill = new HistoryBackfill({
    session: active,
    list,
    ...(mode !== undefined && { mode }),
    clock,
    now: () => clock.now,
    request: (page) => {
      requests.push(page);
      return Promise.resolve();
    },
    render: (item) => ({
      text: item.type === "event" ? `s4 ${item.event.seq}` : "gap",
    }),
    draw: () => undefined,
  });
  const last = first + current - 1;
  backfill.observe({
    type: "subscribed",
    id: "s",
    session: active,
    through: last,
  });
  backfill.observe({
    type: "event",
    replay: true,
    event: {
      v: 1,
      session: active,
      seq: first,
      time: "2026-12-20T00:00:00Z",
      generation: 1,
      kind: "line",
      ending: "newline",
      text: "",
    },
  });
  backfill.observe({ type: "live" });
  /** The answer to the last request: every number below it. */
  const answer = () => {
    const page = requests.at(-1);
    if (page === undefined) throw new Error("nothing was requested");
    const nextBefore = Math.max(1, page.before - page.limit);
    const reply: Page = {
      type: "history",
      session: active,
      id: page.id,
      before: page.before,
      nextBefore,
      items: Array.from({ length: page.before - nextBefore }, (_, at) => ({
        type: "event",
        event: {
          v: 1,
          session: active,
          seq: nextBefore + at,
          time: "2026-12-20T00:00:00Z",
          generation: 1,
          kind: "line",
          ending: "newline",
          text: "",
        },
      })),
    };
    equal(backfill.receive(reply), true);
  };
  return { list, backfill, requests, clock, answer };
}

/**
 * What is left of the earlier sessions is the end of them, so no entry of a
 * later session is gone while an earlier one remains. After them, the current
 * session's numbers run on without a break.
 */
function check(list: Sections, message: string) {
  const kept = list.entries.slice(0, list.section);
  equal(kept, earlier.slice(earlier.length - kept.length), `${message}: kept`);
  const numbers = list.entries
    .slice(list.section)
    .map(({ through }) => through);
  const first = numbers[0] ?? 0;
  equal(
    numbers.every((number, at) => number === first + at),
    true,
    `${message}: in order`,
  );
  equal(list.count <= maximumScrollbackEvents, true, `${message}: the cap`);
}

test("pages trim each earlier session in turn, then stop when the current one fills the cap", () => {
  const { list, backfill, requests, answer } = setUp(20_001);
  const gone: string[] = [];
  for (let page = 1; ; page++) {
    backfill.load();
    if (requests.length < page) break;
    answer();
    check(list, `page ${page}`);
    for (const name of ["s1 2999", "d2", "s2 0", "d3", "s3 1999", "d4"])
      if (
        !gone.includes(name) &&
        !list.entries.some(({ text }) => text === name)
      )
        gone.push(name);
    if (list.earlierCount > 0)
      equal(backfill.notice, "earlier sessions trimmed", `page ${page}`);
  }
  // Each went in its turn.
  equal(gone, ["s1 2999", "d2", "s2 0", "d3", "s3 1999", "d4"]);
  equal([list.earlierCount, list.count], [0, maximumScrollbackEvents]);
  equal(backfill.notice, "scrollback is full");
  // The current session itself is never evicted for a page.
  equal(list.entries.at(-1)?.through, 20_000 + current);
  equal(list.entries[0]?.through, 20_001 + current - maximumScrollbackEvents);
});

test("the start of the current session stops the trimming", () => {
  const { list, backfill, requests, answer } = setUp(1_001);
  while (requests.length < 10) {
    const before = requests.length;
    backfill.load();
    if (requests.length === before) break;
    answer();
    check(list, `page ${requests.length}`);
  }
  equal(backfill.notice, "start of history");
  // The one free place, and 999 of the earlier sessions'.
  equal(list.earlierCount, earlier.length - 999);
  equal(list.entries[0], earlier[999]);
  equal(list.entries[list.section]?.through, 1);
});

test("a page within the free space trims nothing", () => {
  const { list, backfill, requests, answer } = setUp(20_001);
  // Live output was evicted, so there is room.
  for (let at = 0; at < 300; at++) list.entries.pop();
  backfill.load();
  equal(requests[0]?.limit, 200);
  answer();
  equal([list.earlierCount, backfill.notice], [earlier.length, ""]);
});

test("left idle, loading everything trims the earlier sessions by itself", () => {
  const { list, backfill, requests, clock, answer } = setUp(
    20_001,
    HistoryBackfillMode.All,
  );
  backfill.activity();
  for (let page = 1; page < 1_000; page++) {
    clock.advance(500);
    if (requests.length < page) break;
    answer();
    check(list, `page ${page}`);
  }
  equal([list.earlierCount, list.count], [0, maximumScrollbackEvents]);
  equal(backfill.notice, "scrollback is full");
  clock.advance(10_000);
  equal(requests.length, Math.ceil((earlier.length + 1) / 200));
});

await runSuite();
