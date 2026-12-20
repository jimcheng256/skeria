import {
  HistoryBackfill,
  maximumScrollbackEvents,
} from "../../src/tui/history-backfill.ts";
import type { Message } from "../../src/service/messages.ts";
import type { Entry } from "../../src/tui/virtual-list.ts";
import { equal, runSuite, test } from "./suite.ts";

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

function harness(count = 0) {
  const entries: Entry[] = [];
  const requests: { id: string; before: number; limit: number }[] = [];
  const list = {
    get count() {
      return count + entries.length;
    },
    prepend(older: readonly Entry[]) {
      entries.unshift(...older);
    },
  };
  const backfill = new HistoryBackfill({
    session: active,
    list,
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

await runSuite();
