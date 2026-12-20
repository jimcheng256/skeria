/*
 * Uses the lists at random, and compares the screen after each step with all
 * of the entries wrapped the simple way.
 *
 *     list-check container|growing|virtual FIRST-SEED COUNT
 */
import "./setup.ts";
import { ContainerList } from "./lists/container-list.ts";
import { GrowingList } from "./lists/growing-list.ts";
import { wrapEntry, type Entry } from "./lists/list.ts";
import { Samples } from "./lists/samples.ts";
import { stage } from "./lists/stage.ts";
import { VirtualList } from "./lists/virtual-list.ts";

const plain = (line: string) =>
  line.replace(/\u001b(\[[\d;]*m|\]8;;\u0007)/g, "").trimEnd();

class Mismatch extends Error {}
const check = (isRight: boolean, what: string) => {
  if (!isRight) throw new Mismatch(what);
};

async function run(kind: string, seed: number, steps: number): Promise<number> {
  const samples = new Samples(seed);
  const entries: Entry[] = [];
  // Half of them never get to wrap anything in the background after a resize.
  const settles = samples.random(2) === 0;
  const virtual = new VirtualList(
    1 + samples.random(260),
    settles ? 5 : 1_000_000,
  );
  const list =
    kind === "virtual"
      ? virtual
      : kind === "growing"
        ? new GrowingList(1_000_000)
        : new ContainerList();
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
        rows.push({ text: plain(text), entry: wrapped, row });
    const last =
      unfinished === undefined ? [] : wrapEntry(unfinished, wrappedFor);
    unfinishedRows = last.length;
    for (const [row, text] of last.entries())
      rows.push({ text: plain(text), entry: entries.length, row });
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
    check(
      JSON.stringify(found) === JSON.stringify(wanted),
      `${what}\n  wanted ${JSON.stringify(wanted.slice(0, 4))}\n  found  ${JSON.stringify(found.slice(0, 4))}`,
    );
    check(
      (at === undefined) === scroll.isFollowingEnd,
      `${what}: following is ${scroll.isFollowingEnd}`,
    );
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
    if (kind === "virtual" && choice < 15) {
      // It stays short, because what to keep at the top when a whole screen
      // goes away is not defined.
      const text = samples.next().text?.slice(0, 5 + samples.random(20));
      what = text === undefined ? "nothing unfinished" : `unfinished ${text}`;
      unfinished =
        text === undefined || text.includes("\u001b")
          ? undefined
          : { seq: -1, text };
      virtual.setUnfinished(unfinished);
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
    } else if (choice < 92 && kind !== "container") {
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
      while (settles && kind === "virtual" && virtual.isBusy) {
        await new Promise((done) => setTimeout(done, 5));
        check(performance.now() < until, "never quiet");
      }
    }
    history.push(what);
    tui.renderNow();
    try {
      verify(what);
    } catch (error) {
      throw new Error(
        `${kind}, seed ${seed}, step ${step}: ${String(error)}\n  after ${history.slice(-6).join(", ")}`,
      );
    }
  }
  virtual.dispose();
  tui.stop();
  return steps;
}

// The arguments: which list, the first seed, and how many.
const scope = globalThis as unknown as { tjs?: { args: string[] } };
const [kind = "", first = "1", count = "25"] = (
  scope.tjs?.args ?? process.argv
).slice(-3);
let steps = 0;
const problems: string[] = [];
for (let seed = Number(first); seed < Number(first) + Number(count); seed++)
  try {
    steps += await run(kind, seed, 80);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
console.log(
  `${problems.length === 0 ? "right" : "WRONG"}: ${kind}, ${steps} steps, ${problems.length} of ${count} runs wrong`,
);
for (const problem of problems.slice(0, 3)) console.log(problem);
