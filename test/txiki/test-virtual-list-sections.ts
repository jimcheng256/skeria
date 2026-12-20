import { stage, unstyled } from "./tui-stage.ts";
import { visibleWidth } from "@earendil-works/pi-tui/dist/utils.js";
import {
  VirtualList,
  wrapEntry,
  type Entry,
} from "../../src/tui/virtual-list.ts";
import { Samples } from "./list-samples.ts";
import { equal, runSuite, test } from "./suite.ts";

// Dividers between sessions, and pages inserted after them.

/** Distinct lines, each one row wide at 40 columns. */
const lines = (name: string, count: number): Entry[] =>
  Array.from({ length: count }, (_, index) => ({ text: `${name} ${index}` }));

const divider = (name: string): Entry => ({
  text: ` ${name} `,
  banner: "shade",
});

/** Everything in the list, on a screen tall enough to show it all. */
function everything(shown: () => string[]): string[] {
  const rows = shown();
  while (rows.at(-1) === "") rows.pop();
  return rows;
}

test("a banner fills every row, at any width", () => {
  for (const banner of ["shade", "rule"] as const)
    for (const width of [40, 23, 8]) {
      const rows = wrapEntry({ text: " new session · 14:02 ", banner }, width);
      equal(
        rows.map((row) => visibleWidth(row)),
        rows.map(() => width),
        `${banner} at ${width}`,
      );
      if (width === 40) equal(rows.length, 1, `${banner} fits in one row`);
      else if (width === 8) equal(rows.length > 1, true, `${banner} wraps`);
      for (const row of rows)
        equal(
          banner === "shade"
            ? row.startsWith("\u001b[48;5;236m") && row.endsWith("\u001b[49m")
            : row.startsWith("\u001b[2m") &&
                row.endsWith("─\u001b[22m") &&
                !row.includes("\u001b[48"),
          true,
          `${banner} is styled: ${JSON.stringify(row)}`,
        );
    }
  equal(
    unstyled(
      wrapEntry({ text: "── new session ", banner: "rule" }, 20)[0] ?? "",
    ),
    "── new session ─────",
  );
  equal(
    unstyled(
      wrapEntry({ text: " new session ", banner: "shade" }, 20)[0] ?? "",
    ),
    " new session",
  );
  equal(wrapEntry({ banner: "shade" }, 20), []);
});

test("a banner fills its row again after a resize", () => {
  const list = new VirtualList(10);
  const { terminal, tui, scroll } = stage(list, 40, 12);
  list.add({ text: "before" });
  list.add(divider("new session · 14:02"));
  list.add({ text: "after" });
  tui.renderNow();
  for (const columns of [40, 60, 12, 40]) {
    terminal.resize(columns, 12);
    tui.renderNow();
    const rows = tui
      .getScreenLines()
      .slice(0, scroll.viewportHeight)
      .filter((row) => row.includes("\u001b[48;5;236m"));
    equal(rows.length > 0, true, `a banner at ${columns}`);
    for (const row of rows) equal(visibleWidth(row), columns, `${columns}`);
  }
  list.dispose();
  tui.stop();
});

test("without sections, a page goes before everything", () => {
  const list = new VirtualList(10);
  const { tui, shown } = stage(list, 40, 40);
  for (const entry of lines("live", 3)) list.add(entry);
  equal([list.earlierCount, list.isAtOrAboveSection], [0, true]);
  list.prepend(lines("page", 2));
  tui.renderNow();
  equal(everything(shown), ["page 0", "page 1", "live 0", "live 1", "live 2"]);
  list.dispose();
  tui.stop();
});

test("a page goes between the divider and its section", () => {
  const list = new VirtualList(10);
  const { tui, shown } = stage(list, 40, 40);
  for (const entry of lines("s1", 3)) list.add(entry);
  list.setUnfinished({ text: "old tail" });
  list.setUnfinished();
  list.add(divider("d2"));
  list.setUnfinished({ text: "tail" });
  list.startSection();
  for (const entry of lines("s2", 2)) list.add(entry);
  equal([list.earlierCount, list.count], [4, 6]);
  list.prepend(lines("p2a", 2));
  list.prepend(lines("p2b", 1));
  tui.renderNow();
  equal(everything(shown), [
    "s1 0",
    "s1 1",
    "s1 2",
    " d2",
    "p2b 0",
    "p2a 0",
    "p2a 1",
    "s2 0",
    "s2 1",
    "tail",
  ]);
  equal(list.earlierCount, 4);
  list.dispose();
  tui.stop();
});

test("each new section takes the pages, and the earlier ones keep theirs", () => {
  const list = new VirtualList(10);
  const { tui, shown } = stage(list, 40, 40);
  const expected: string[] = [];
  for (const section of ["s1", "s2", "s3", "s4"]) {
    if (section !== "s1") {
      list.add(divider(`d${section}`));
      list.startSection();
      expected.push(` d${section}`);
    }
    for (const entry of lines(section, 2)) list.add(entry);
    list.prepend(lines(`${section}p`, 1));
    expected.push(`${section}p 0`, `${section} 0`, `${section} 1`);
    tui.renderNow();
    equal(everything(shown), expected, `after ${section}`);
  }
  list.dispose();
  tui.stop();
});

test("a page below the view leaves the view still, and one above it moves it", () => {
  const list = new VirtualList(10);
  const { tui, scroll, shown } = stage(list, 40, 12);
  list.add({ text: "s1 wraps ".repeat(12) });
  for (const entry of lines("s1", 30)) list.add(entry);
  list.add(divider("d2"));
  list.startSection();
  for (const entry of lines("s2", 30)) list.add(entry);
  tui.renderNow();
  // In the earlier session, inside the wrapped line.
  scroll.scrollTo(1);
  tui.renderNow();
  const above = shown();
  equal(list.top, { entry: 0, row: 1 });
  list.prepend(lines("page", 5));
  tui.renderNow();
  equal(
    [list.top, shown(), scroll.isFollowingEnd],
    [{ entry: 0, row: 1 }, above, false],
  );
  equal(list.isAtOrAboveSection, true, "in the earlier session");
  // In the current session, which grows above the view.
  scroll.scrollTo(40);
  tui.renderNow();
  equal(list.isAtOrAboveSection, false, "in the current session");
  const below = shown();
  const top = list.top;
  list.prepend([{ text: "long page ".repeat(9) }, ...lines("page", 2)]);
  tui.renderNow();
  equal([list.top, shown()], [{ entry: top.entry + 3, row: top.row }, below]);
  // Following the end keeps following.
  scroll.scrollToEnd();
  tui.renderNow();
  list.prepend(lines("more", 3));
  tui.renderNow();
  equal([scroll.isFollowingEnd, shown().at(-1)], [true, "s2 29"]);
  list.dispose();
  tui.stop();
});

test("evicting earlier sections moves the boundary, down to the head", () => {
  const list = new VirtualList(10);
  const { tui, shown } = stage(list, 40, 40);
  for (const entry of lines("s1", 2)) list.add(entry);
  list.add(divider("d2"));
  list.startSection();
  for (const entry of lines("s2", 2)) list.add(entry);
  equal(list.earlierCount, 3);
  equal(list.removeOldest()?.text, "s1 0");
  equal(list.earlierCount, 2);
  list.prepend(lines("p", 1));
  equal(list.removeOldest()?.text, "s1 1");
  equal(list.removeOldest()?.text, " d2 ");
  equal(list.earlierCount, 0);
  list.prepend(lines("q", 1));
  tui.renderNow();
  equal(everything(shown), ["q 0", "p 0", "s2 0", "s2 1"]);
  // Then the current section itself, as before.
  equal(list.removeOldest()?.text, "q 0");
  list.prepend(lines("r", 1));
  tui.renderNow();
  equal(everything(shown), ["r 0", "p 0", "s2 0", "s2 1"]);
  list.dispose();
  tui.stop();
});

test("compacting after many evictions keeps the boundary", () => {
  const list = new VirtualList(4);
  const { tui, scroll, shown } = stage(list, 40, 12);
  for (const entry of lines("s1", 300)) list.add(entry);
  list.add(divider("d2"));
  list.startSection();
  for (const entry of lines("s2", 20)) list.add(entry);
  tui.renderNow();
  for (let index = 0; index < 298; index++) list.removeOldest();
  equal([list.earlierCount, list.count], [3, 23]);
  list.prepend(lines("p", 2));
  scroll.scrollToStart();
  tui.renderNow();
  equal(shown().slice(0, 6), ["s1 298", "s1 299", " d2", "p 0", "p 1", "s2 0"]);
  scroll.scrollTo(3);
  tui.renderNow();
  equal([shown()[0], list.isAtOrAboveSection], ["p 0", true]);
  scroll.scrollTo(4);
  tui.renderNow();
  equal([shown()[0], list.isAtOrAboveSection], ["p 1", false]);
  list.dispose();
  tui.stop();
});

/**
 * Sections, pages and evictions at random. The screen must match the same
 * entries wrapped from scratch, at its start and at its end.
 */
function runSections(seed: number, steps: number): void {
  const samples = new Samples(seed);
  const list = new VirtualList(1 + samples.random(40));
  const { terminal, tui, scroll, shown } = stage(list, 50, 20);
  const model: Entry[] = [];
  let section = 0;
  let page = 0;
  const history: string[] = [];
  const rowsOf = () =>
    model.flatMap((entry) =>
      wrapEntry(entry, terminal.columns).map((row) => unstyled(row)),
    );
  for (let step = 0; step < steps; step++) {
    const choice = samples.random(100);
    let what: string;
    if (choice < 30) {
      const count = 1 + samples.random(samples.random(10) === 0 ? 60 : 6);
      what = `add ${count}`;
      for (let index = 0; index < count; index++) {
        const entry = samples.next();
        model.push(entry);
        list.add(entry);
      }
    } else if (choice < 40) {
      what = "new section";
      const entry: Entry = {
        text: `── section ${step} `,
        banner: samples.random(2) === 0 ? "shade" : "rule",
      };
      model.push(entry);
      list.add(entry);
      list.startSection();
      section = model.length;
    } else if (choice < 60) {
      const count = 1 + samples.random(samples.random(10) === 0 ? 60 : 6);
      what = `prepend ${count}`;
      const entries = Array.from({ length: count }, () => {
        const entry = samples.next();
        return entry.text === undefined
          ? entry
          : { text: `page ${++page} ${entry.text}` };
      });
      model.splice(section, 0, ...entries);
      list.prepend(entries);
    } else if (choice < 80) {
      const count = 1 + samples.random(samples.random(5) === 0 ? 80 : 6);
      what = `evict ${count}`;
      for (let index = 0; index < count && model.length > 0; index++) {
        equal(list.earlierCount, section, `${what}: earlier`);
        equal(list.removeOldest(), model.shift(), `${what}: oldest`);
        section = Math.max(0, section - 1);
      }
    } else {
      const columns = 10 + samples.random(80);
      what = `resize to ${columns}`;
      terminal.resize(columns, 20);
    }
    history.push(what);
    try {
      equal([list.count, list.earlierCount], [model.length, section], what);
      const rows = rowsOf();
      scroll.scrollToEnd();
      tui.renderNow();
      const height = scroll.viewportHeight;
      const end = rows.slice(Math.max(0, rows.length - height));
      equal(shown().slice(0, end.length), end, `${what}: the end`);
      scroll.scrollToStart();
      tui.renderNow();
      equal(
        shown().slice(0, Math.min(height, rows.length)),
        rows.slice(0, height),
        `${what}: the start`,
      );
      equal(list.isAtOrAboveSection, true, `${what}: at the start`);
      // At the end, the section's start is at or below the top only if shown.
      const sectionRow = model
        .slice(0, section)
        .reduce(
          (sum, entry) => sum + wrapEntry(entry, terminal.columns).length,
          0,
        );
      scroll.scrollToEnd();
      tui.renderNow();
      equal(
        list.isAtOrAboveSection,
        sectionRow >= rows.length - height,
        `${what}: at the end, the section at row ${sectionRow}`,
      );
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

test("sections, pages and evictions match a list wrapped from scratch", () => {
  for (let seed = 1; seed <= 10; seed++) runSections(seed, 50);
});

await runSuite();
