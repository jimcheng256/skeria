import { stage, unstyled } from "./tui-stage.ts";
import {
  VirtualList,
  wrapEntry,
  type Entry,
} from "../../src/tui/virtual-list.ts";
import { equal, runSuite, test } from "./suite.ts";

/** Entries like those of a game. The same seed gives the same ones. */
class Samples {
  #seed: number;
  #seq = 0;

  constructor(seed: number) {
    this.#seed = seed;
  }

  /** A whole number below `limit`. */
  random(limit: number): number {
    this.#seed = (this.#seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((this.#seed / 2_147_483_648) * limit);
  }

  next(): Entry {
    const seq = ++this.#seq;
    const kind = this.random(1_000);
    if (kind < 250) return {};
    if (kind < 320) return { text: "" };
    if (kind < 700) return { text: `#${seq} ${this.#words(6)}` };
    if (kind < 800)
      return {
        text: `\u001b[3${this.random(8)}m#${seq} ${this.#words(9)}\u001b[0m`,
      };
    if (kind < 830)
      return {
        text: `#${seq} ${"市場の広場👋🏽".repeat(1 + this.random(9))}`,
      };
    if (kind < 998)
      return { text: `#${seq} ${this.#words(20 + this.random(60))}` };
    return { text: `#${seq} ${this.#words(400)}` };
  }

  #words(count: number): string {
    const all = [
      "the",
      "road",
      "runs",
      "north",
      "between",
      "low",
      "stone",
      "walls",
      "a",
      "guard",
      "nods",
    ];
    return Array.from(
      { length: count },
      () => all[this.random(all.length)],
    ).join(" ");
  }
}

/** Use a list at random, and check the screen after each step. */
async function run(seed: number, steps: number): Promise<void> {
  const samples = new Samples(seed);
  const entries: Entry[] = [];
  // Half of them never get to wrap anything in the background after a resize.
  const settles = samples.random(2) === 0;
  const list = new VirtualList(
    1 + samples.random(260),
    settles ? 5 : 1_000_000,
  );
  const { terminal, tui, scroll, shown } = stage(list, 80, 24);
  const add = (count: number) => {
    for (; count > 0; count--) {
      const entry = samples.next();
      entries.push(entry);
      list.add(entry);
    }
  };
  /** Every row, and the entry that it belongs to. */
  let rows: { text: string; entry: number; row: number }[] = [];
  let wrappedFor = 0;
  let wrapped = 0;
  let unfinished: Entry | undefined;
  let unfinishedRows = 0;
  const layOut = () => {
    rows.length -= unfinishedRows;
    unfinishedRows = 0;
    if (terminal.columns !== wrappedFor) {
      wrappedFor = terminal.columns;
      wrapped = 0;
      rows = [];
    }
    for (; wrapped < entries.length; wrapped++)
      for (const [row, text] of wrapEntry(
        entries[wrapped] as Entry,
        wrappedFor,
      ).entries())
        rows.push({ text: unstyled(text), entry: wrapped, row });
    const last =
      unfinished === undefined ? [] : wrapEntry(unfinished, wrappedFor);
    unfinishedRows = last.length;
    for (const [row, text] of last.entries())
      rows.push({ text: unstyled(text), entry: entries.length, row });
  };
  /** Where the screen is in all of the rows. Undefined at the end. */
  let at: number | undefined;
  const history: string[] = [];
  const verify = (what: string) => {
    layOut();
    const height = scroll.viewportHeight;
    const start = at ?? Math.max(0, rows.length - height);
    const wanted = Array.from(
      { length: height },
      (_, index) => rows[start + index]?.text ?? "",
    );
    const found = shown();
    equal(found, wanted, what);
    equal(scroll.isFollowingEnd, at === undefined, `${what}: following`);
  };
  const settleAt = (row: number) => {
    layOut();
    const end = Math.max(0, rows.length - scroll.viewportHeight);
    at = Math.max(0, row) >= end ? undefined : Math.max(0, row);
  };

  // Short histories and small moves keep it near the two ends, where most can
  // go wrong.
  const isShort = samples.random(2) === 0;
  add(samples.random(isShort ? 150 : 700));
  tui.renderNow();
  verify("start");
  for (let step = 0; step < steps; step++) {
    const choice = samples.random(100);
    let what: string;
    if (choice < 15) {
      // It stays short, because what to keep at the top when a whole screen
      // goes away is not defined.
      const text = samples.next().text?.slice(0, 5 + samples.random(20));
      what = text === undefined ? "nothing unfinished" : `unfinished ${text}`;
      unfinished =
        text === undefined || text.includes("\u001b") ? undefined : { text };
      list.setUnfinished(unfinished);
      if (at !== undefined) settleAt(at);
    } else if (choice < 35) {
      const count = choice > 32 && !isShort ? 300 : 1 + samples.random(4);
      what = `add ${count}`;
      add(count);
    } else if (choice < 70) {
      const by =
        samples.random(2) === 0
          ? samples.random(48) - 30
          : samples.random(4 * terminal.rows) - 2 * terminal.rows;
      what = `scroll ${by}`;
      layOut();
      const from = at ?? Math.max(0, rows.length - scroll.viewportHeight);
      scroll.scrollBy(by);
      if (by !== 0) settleAt(from + by);
    } else if (choice < 76) {
      what = "to the end";
      scroll.scrollToEnd();
      at = undefined;
    } else if (choice < 82) {
      what = "to the start";
      scroll.scrollToStart();
      settleAt(0);
    } else if (choice < 92) {
      layOut();
      const top = at === undefined ? undefined : rows[at];
      const columns = 10 + samples.random(110);
      const height = 8 + samples.random(40);
      what = `resize to ${columns} x ${height}`;
      terminal.resize(columns, height);
      tui.renderNow();
      layOut();
      if (top !== undefined) {
        // The same entry is at the top, as far into it as it still goes.
        const found = rows.filter(({ entry }) => entry === top.entry).length;
        const first = rows.findIndex(({ entry }) => entry === top.entry);
        settleAt(first + Math.min(top.row, found - 1));
      }
    } else if (choice < 96) {
      what = "wait a moment";
      await new Promise((done) => setTimeout(done, samples.random(5)));
    } else {
      what = "wait until it is quiet";
      const until = performance.now() + 5_000;
      while (settles && list.isBusy) {
        await new Promise((done) => setTimeout(done, 5));
        if (performance.now() > until) throw new Error("never quiet");
      }
    }
    history.push(what);
    tui.renderNow();
    try {
      verify(what);
    } catch (error) {
      throw new Error(
        `seed ${seed}, step ${step}: ${String(error)}\n  after ${history.slice(-6).join(", ")}`,
        { cause: error },
      );
    }
  }
  list.dispose();
  tui.stop();
}

test("the screen always shows what simple wrapping would", async () => {
  for (let seed = 1; seed <= 25; seed++) await run(seed, 80);
});

test("an empty line takes a row, and an entry without text none", () => {
  const list = new VirtualList(10);
  const { tui, shown } = stage(list, 40, 12);
  for (const entry of [{ text: "a" }, {}, { text: "" }, { text: "b" }])
    list.add(entry);
  tui.renderNow();
  equal(shown().slice(0, 4), ["a", "", "b", ""]);
  list.dispose();
  tui.stop();
});

test("a finished line takes the place of the unfinished one", () => {
  const list = new VirtualList(10);
  const { tui, shown } = stage(list, 40, 12);
  list.setUnfinished({ text: "HP 1" });
  list.add({ text: "before it" });
  tui.renderNow();
  equal(shown().slice(0, 3), ["before it", "HP 1", ""]);
  list.setUnfinished();
  list.add({ text: "HP 10" });
  tui.renderNow();
  equal(shown().slice(0, 3), ["before it", "HP 10", ""]);
  list.dispose();
  tui.stop();
});

test("prepending keeps the same wrapped row and unfinished tail", () => {
  const list = new VirtualList(10);
  const { tui, scroll, shown } = stage(list, 40, 12);
  list.add({ text: "first ".repeat(30) });
  for (let index = 0; index < 20; index++) list.add({ text: `line ${index}` });
  list.setUnfinished({ text: "tail" });
  tui.renderNow();
  scroll.scrollTo(2);
  tui.renderNow();
  equal(list.top.row, 2);
  const before = shown();
  list.prepend([{ text: "older ".repeat(20) }, { text: "oldest page ends" }]);
  tui.renderNow();
  equal(list.top, { entry: 2, row: 2 });
  equal(shown(), before);
  scroll.scrollToEnd();
  tui.renderNow();
  list.prepend([{ text: "earlier still" }]);
  tui.renderNow();
  equal([scroll.isFollowingEnd, shown().at(-1)], [true, "tail"]);
  list.dispose();
  tui.stop();
});

test("oldest entries are evicted without moving a surviving anchor", () => {
  const list = new VirtualList(10);
  const { tui, scroll, shown } = stage(list, 40, 12);
  for (let index = 0; index < 290; index++)
    list.add({ text: `line ${index}`, through: index + 1 });
  tui.renderNow();
  scroll.scrollTo(260);
  tui.renderNow();
  for (let index = 0; index < 256; index++)
    equal(list.removeOldest()?.through, index + 1);
  tui.renderNow();
  equal([list.count, shown()[0]], [34, "line 260"]);
  for (let index = 0; index < 5; index++) list.removeOldest();
  tui.renderNow();
  equal([list.count, shown()[0], scroll.scrollTop], [29, "line 261", 0]);
  list.dispose();
  tui.stop();
});

await runSuite();
