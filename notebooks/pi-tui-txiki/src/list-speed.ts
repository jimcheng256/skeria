/*
 * How long the lists take, in milliseconds.
 *
 *     list-speed container|growing|virtual ENTRIES
 */
import "./setup.ts";
import { ContainerList } from "./lists/container-list.ts";
import { GrowingList } from "./lists/growing-list.ts";
import { Samples } from "./lists/samples.ts";
import { stage } from "./lists/stage.ts";
import { VirtualList } from "./lists/virtual-list.ts";

const scope = globalThis as unknown as { tjs?: { args: string[] } };
const [kind = "", size = "1000"] = (scope.tjs?.args ?? process.argv).slice(-2);
const virtual = kind === "virtual" ? new VirtualList(3_000) : undefined;
const list =
  virtual ??
  (kind === "growing" ? new GrowingList(1_000_000) : new ContainerList());
const { terminal, tui, scroll } = stage(list, 100, 40);
const samples = new Samples(7);
const next = () => {
  const entry = samples.next();
  // A very long line from time to time.
  return entry.seq % 2_000 === 0
    ? { ...entry, text: "north and south ".repeat(625) }
    : entry;
};

const time = (run: () => void) => {
  const started = performance.now();
  run();
  return performance.now() - started;
};
/** The middle and the longest time of some frames. */
const frames = (count: number, change: () => void) => {
  const times = Array.from({ length: count }, () =>
    time(() => {
      change();
      tui.renderNow();
    }),
  ).sort((a, b) => a - b);
  return [times[count >> 1] ?? 0, times[count - 1] ?? 0];
};
/** The longest time that nothing else could happen, until it is quiet. */
const quiet = async () => {
  const started = performance.now();
  let longest = 0;
  let last = started;
  while (virtual?.isBusy === true) {
    await new Promise((done) => setTimeout(done, 1));
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }
  return [last - started, longest];
};

const results: Record<string, number[]> = {};
results["add all"] = [
  time(() => {
    for (let left = Number(size); left > 0; left--) list.add(next());
  }),
];
results["first frame"] = [
  time(() => {
    tui.renderNow();
  }),
];
results["then quiet, longest pause"] = await quiet();
const rounds = kind === "container" && Number(size) > 5_000 ? 9 : 51;
results["add one"] = frames(rounds, () => {
  list.add(next());
});
results["scroll 3 up"] = frames(rounds, () => scroll.scrollBy(-3));
results["add one, scrolled back"] = frames(rounds, () => {
  list.add(next());
});
results["page up"] = frames(rounds, () => scroll.scrollBy(-36));
results["resize, scrolled back"] = [
  time(() => {
    terminal.resize(90, 40);
    tui.renderNow();
  }),
];
results["then quiet, longest pause "] = await quiet();
scroll.scrollToEnd();
tui.renderNow();
results["resize, at the end"] = [
  time(() => {
    terminal.resize(80, 40);
    tui.renderNow();
  }),
];
await quiet();
results["jump to the start"] = [
  time(() => {
    scroll.scrollToStart();
    tui.renderNow();
  }),
];
let count = 0;
results["read every row, as search does"] = [
  time(() => {
    count = Array.from(list.render(80)).length;
  }),
];
tui.stop();
console.log(`${kind}, ${size} entries, ${count} rows`);
for (const [name, values] of Object.entries(results))
  console.log(
    `  ${name.trim().padEnd(32)}${values.map((value) => value.toFixed(1).padStart(9)).join("")}`,
  );
