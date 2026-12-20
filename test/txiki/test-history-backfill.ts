import {
  HistoryBackfill,
  HistoryBackfillMode,
  maximumScrollbackEvents,
  trimScrollback,
} from "../../src/tui/history-backfill.ts";
import type { Message } from "../../src/service/messages.ts";
import type { Entry } from "../../src/tui/virtual-list.ts";
import { equal, runSuite, test } from "./suite.ts";
import { ManualClock } from "./manual-clock.ts";

type Page = Extract<Message, { type: "history" }>;
type Item = Page["items"][number];
const active = "fixture";

const line = (seq: number): Item => ({
  type: "event",
  event: {
    v: 1,
    session: active,
    seq,
    time: "2026-12-19T00:00:00Z",
    generation: 1,
    kind: "line",
    ending: "newline",
    text: `line ${seq}`,
  },
});
const gap = (from: number, to: number): Item => ({
  type: "gap",
  from,
  to,
  reason: "not-recorded",
});

function harness(count = 0, mode?: HistoryBackfillMode) {
  const entries: Entry[] = [];
  const requests: { id: string; before: number; limit: number }[] = [];
  const clock = new ManualClock();
  let atTop = false;
  const list = {
    get count() {
      return count + entries.length;
    },
    // Earlier sessions are left to test-history-sessions.ts.
    earlierCount: 0,
    prepend(older: readonly Entry[]) {
      entries.unshift(...older);
    },
    removeOldest: () => undefined,
  };
  const backfill = new HistoryBackfill({
    session: active,
    list,
    ...(mode !== undefined && { mode }),
    clock,
    now: () => clock.now,
    atTop: () => atTop,
    request: (page) => {
      requests.push(page);
      return Promise.resolve();
    },
    render: (item) => ({
      text: item.type === "event" ? String(item.event.seq) : "gap",
    }),
    draw: () => undefined,
  });
  backfill.observe({
    type: "subscribed",
    id: "subscribe",
    session: active,
    through: 99,
  });
  backfill.observe({ type: "live" });
  const reply = (fields: Partial<Page> = {}): Page => ({
    type: "history",
    session: active,
    id: requests.at(-1)?.id ?? "never requested",
    before: requests.at(-1)?.before ?? 100,
    nextBefore: 80,
    items: [line(85), gap(86, 89), line(90)],
    ...fields,
  });
  return {
    backfill,
    entries,
    requests,
    reply,
    clock,
    viewport: (top: boolean) => {
      atTop = top;
      backfill.viewportSettled();
    },
    arrive: () => {
      count++;
    },
  };
}

test("a stale reply leaves the active load pending", () => {
  const { backfill, entries, requests, reply } = harness();
  backfill.load();
  equal(backfill.receive(reply({ id: "stale" })), true);
  equal(
    backfill.receive({
      type: "error",
      id: "history-0",
      code: "bad-position",
      message: "stale",
    }),
    true,
  );
  backfill.load();
  equal(requests.length, 1);
  equal(entries, []);
  backfill.receive(reply());
  equal(
    entries.map((entry) => entry.through),
    [85, 89, 90],
  );
  backfill.load();
  equal(requests.at(-1)?.before, 80);
});

test("an invalid matching reply leaves the complete page available for retry", () => {
  const badFields: Partial<Page>[] = [
    { session: "different" },
    { before: 99 },
    { nextBefore: 100 },
    { nextBefore: 1.25 },
    { nextBefore: 0 },
    { items: null } as unknown as Partial<Page>,
    { items: Array.from({ length: 201 }, () => line(85)) },
    { items: [line(85), line(100)] },
    { items: [line(85), line(79)] },
    { items: [line(85), line(84)] },
    { items: [gap(85, 88), gap(88, 91)] },
    {
      items: [
        line(85),
        {
          type: "event",
          event: { kind: "line", seq: 90, session: active },
        } as Item,
      ],
    },
  ];
  for (const fields of badFields) {
    const { backfill, entries, requests, reply } = harness();
    backfill.load();
    backfill.receive(reply(fields));
    equal(entries, []);
    equal(backfill.notice, "invalid history reply");
    backfill.load();
    equal(
      requests.map((it) => it.before),
      [100, 100],
    );
  }
});

test("a history error allows retry and closing abandons a pending page", () => {
  const { backfill, entries, requests, reply } = harness();
  backfill.load();
  const { id } = reply();
  equal(
    backfill.receive({
      type: "error",
      id: "other",
      code: "bad-request",
      message: "unrelated",
    }),
    false,
  );
  equal(
    backfill.receive({
      type: "error",
      id,
      code: "history-busy",
      message: "a page is pending",
    }),
    true,
  );
  equal(backfill.notice, "a page is pending");
  backfill.load();
  equal(
    requests.map((it) => it.before),
    [100, 100],
  );
  backfill.close();
  backfill.receive(reply());
  backfill.load();
  equal([entries, requests.length, backfill.notice], [[], 2, ""]);
});

test("capacity gained by eviction and lost to live appends bounds the covered page", () => {
  const { backfill, entries, requests, reply, arrive } = harness(
    maximumScrollbackEvents - 2,
  );
  backfill.evicted(109);
  backfill.load();
  equal([requests[0]?.before, requests[0]?.limit], [110, 2]);
  arrive();
  backfill.receive(reply({ items: [line(85), line(90)] }));
  equal(
    entries.map((it) => it.through),
    [90],
  );
  equal(backfill.notice, "scrollback is full");
  backfill.load();
  equal(requests.length, 1);
  entries.pop();
  backfill.load();
  equal(requests.at(-1)?.before, 86);
  backfill.receive(reply({ nextBefore: 1, items: [] }));
  equal(backfill.notice, "start of history");
});

test("the default mode only fetches on a manual request", () => {
  const { backfill, clock, requests, viewport, reply } = harness();
  viewport(true);
  backfill.activity();
  clock.advance(1_000);
  equal([clock.pending, requests.length], [0, 0]);
  backfill.load();
  backfill.receive(reply({ items: [] }));
  clock.advance(1_000);
  equal([clock.pending, requests.length], [0, 1]);
});

test("at-top loading rechecks the viewport and continues through empty pages", () => {
  const { backfill, clock, entries, requests, viewport, reply } = harness(
    0,
    HistoryBackfillMode.AtTop,
  );
  clock.advance(1_000);
  equal(requests.length, 0);
  viewport(true);
  viewport(false);
  clock.advance(0);
  equal(requests.length, 0);
  viewport(true);
  viewport(true);
  clock.advance(0);
  backfill.load();
  equal(requests.length, 1);
  backfill.receive(reply({ items: [] }));
  clock.advance(0);
  equal(
    requests.map((it) => it.before),
    [100, 80],
  );
  viewport(false);
  backfill.receive(reply({ nextBefore: 60, items: [line(75)] }));
  clock.advance(1_000);
  equal(requests.length, 2);
  equal(
    entries.map((entry) => entry.through),
    [75],
  );
  viewport(true);
  backfill.close();
  equal(clock.pending, 0);
});

test("idle loading waits 500 ms after activity and after a page completes", () => {
  const { backfill, clock, requests, reply, viewport } = harness(
    0,
    HistoryBackfillMode.All,
  );
  clock.advance(499);
  backfill.activity(); // User input.
  clock.advance(499);
  backfill.activity(); // Live output.
  clock.advance(499);
  viewport(true); // A redraw without input or output keeps the deadline.
  equal([requests.length, clock.pending], [0, 1]);
  clock.advance(1);
  equal([requests.length, clock.pending], [1, 0]);
  backfill.activity();
  backfill.load();
  clock.advance(900);
  equal(requests.length, 1);
  backfill.receive(reply({ items: [] }));
  clock.advance(499);
  equal(requests.length, 1);
  clock.advance(1);
  equal(
    requests.map((it) => it.before),
    [100, 80],
  );
  backfill.receive(reply({ nextBefore: 1, items: [] }));
  clock.advance(500);
  equal([requests.length, clock.pending], [2, 0]);
});

test("both automatic modes insert replies immediately after input or viewport activity", () => {
  for (const mode of [HistoryBackfillMode.AtTop, HistoryBackfillMode.All]) {
    const { backfill, clock, entries, requests, reply, viewport } = harness(
      0,
      mode,
    );
    viewport(true);
    clock.advance(500);
    equal(requests.length, 1);

    clock.advance(100);
    viewport(false);
    backfill.activity();
    clock.advance(1);
    backfill.receive(reply());
    equal(
      entries.map((entry) => entry.through),
      [85, 89, 90],
    );
    equal(backfill.notice, "");
    clock.advance(499);
    equal(requests.length, 1);
    if (mode === HistoryBackfillMode.AtTop) viewport(true);
    clock.advance(1);
    equal(
      requests.map((it) => it.before),
      [100, 80],
    );
  }
});

test("idle loading stops at capacity and clears timers on closure", () => {
  const full = harness(maximumScrollbackEvents - 1, HistoryBackfillMode.All);
  full.clock.advance(500);
  full.backfill.receive(full.reply({ items: [line(85)] }));
  equal(full.backfill.notice, "scrollback is full");
  full.clock.advance(500);
  equal(full.requests.length, 1);
  const closing = harness(0, HistoryBackfillMode.All);
  equal(closing.clock.pending, 1);
  closing.backfill.close();
  equal(closing.clock.pending, 0);
  closing.clock.advance(1_000);
  equal(closing.requests.length, 0);
});

test("a page error pauses automatic fetching until a manual retry succeeds", () => {
  for (const mode of [HistoryBackfillMode.AtTop, HistoryBackfillMode.All]) {
    const { backfill, clock, requests, viewport, reply } = harness(0, mode);
    viewport(true);
    clock.advance(500);
    backfill.receive({
      type: "error",
      id: reply().id,
      code: "history-busy",
      message: "busy",
    });
    backfill.activity();
    viewport(true);
    clock.advance(1_000);
    equal([requests.length, clock.pending, backfill.notice], [1, 0, "busy"]);
    backfill.load();
    backfill.receive(reply({ items: [] }));
    clock.advance(500);
    equal(
      requests.map((it) => it.before),
      [100, 100, 80],
    );
  }
});

test("a reply that arrives after the backfill closed is ignored", () => {
  const { backfill, entries, requests, reply } = harness();
  backfill.load();
  equal(requests.length, 1);
  backfill.close();
  equal(backfill.receive(reply()), true);
  equal(entries, []);
  backfill.load();
  equal(requests.length, 1);
});

/**
 * A list of earlier sessions, then the current one. Entries of earlier
 * sessions carry their own sessions' numbers, which overlap the current one's.
 */
function sections(earlier: readonly Entry[], current: number) {
  const entries = [
    ...earlier,
    ...Array.from({ length: current }, (_, at) => ({ through: at + 1 })),
  ];
  let earlierCount = earlier.length;
  const removed: Entry[] = [];
  return {
    removed,
    list: {
      get count() {
        return entries.length;
      },
      get earlierCount() {
        return earlierCount;
      },
      removeOldest() {
        const entry = entries.shift();
        if (entry !== undefined) removed.push(entry);
        earlierCount = Math.max(0, earlierCount - 1);
        return entry;
      },
    },
  };
}

test("evicting an earlier session's entries never moves the cursor", () => {
  const evicted: number[] = [];
  const history = { evicted: (through: number) => evicted.push(through) };
  // Three earlier sessions and their dividers, whose numbers repeat.
  const earlier: Entry[] = [
    { through: 7_001 },
    { through: 7_002 },
    { text: "divider 2" },
    { through: 3 },
    { text: "divider 3" },
    { through: 9_999 },
    { text: "divider 4" },
  ];
  const { list, removed } = sections(earlier, maximumScrollbackEvents);
  trimScrollback(list, history);
  equal(removed, earlier);
  equal(
    [list.count, list.earlierCount, evicted],
    [maximumScrollbackEvents, 0, []],
  );

  // Once they are gone, the current session's own entries move it.
  const next = sections([{ through: 50 }], maximumScrollbackEvents + 2);
  trimScrollback(next.list, history);
  equal(next.removed.length, 3);
  equal(evicted, [1, 2]);
});

test("within the cap, nothing is evicted", () => {
  const { list, removed } = sections(
    [{ through: 1 }],
    maximumScrollbackEvents - 1,
  );
  trimScrollback(list, undefined);
  equal(removed, []);
});

test("a lost socket drops the page on its way, and a rejoin loads it again", () => {
  const { backfill, entries, requests, reply } = harness();
  backfill.load();
  equal(backfill.notice, "loading older history");
  backfill.lost();
  equal(backfill.notice, "");
  // The reply of the lost socket never comes. A new one is asked for.
  backfill.rejoined();
  backfill.load();
  equal(requests.length, 2);
  equal(requests[1]?.before, requests[0]?.before);
  backfill.receive(reply());
  equal(
    entries.map((entry) => entry.through),
    [85, 89, 90],
  );
});

test("while lost, nothing loads by itself", () => {
  const { backfill, requests, clock } = harness(0, HistoryBackfillMode.All);
  backfill.lost();
  backfill.activity();
  clock.advance(10_000);
  equal(requests.length, 0);
  backfill.rejoined();
  clock.advance(1_000);
  equal(requests.length, 1);
});

await runSuite();
