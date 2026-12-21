import type { Holder } from "../../src/session/control.ts";
import {
  Window,
  windowSettle,
  type Applied,
  type WindowPolicy,
} from "../../src/session/window.ts";
import { ManualClock } from "./manual-clock.ts";
import { equal, runSuite, test } from "./suite.ts";

const holder = (): Holder => ({ lost: () => undefined });
const fixed: WindowPolicy = { follow: false, columns: 100, rows: 24 };
const follow: WindowPolicy = { follow: true, columns: 100, rows: 24 };
const brief = ({ columns, rows, lent }: Applied) =>
  `${columns}x${rows}${lent ? " lent" : ""}`;

function open(policy: WindowPolicy) {
  const clock = new ManualClock();
  const applied: string[] = [];
  const window = new Window(policy, clock, (it) => applied.push(brief(it)));
  return { clock, applied, window, now: () => brief(window.applied) };
}

test("the preset applies at first", () => {
  for (const policy of [fixed, follow]) {
    const { applied, now } = open(policy);
    equal([now(), applied], ["100x24", []]);
  }
});

test("under fixed, a lent size is kept but never applied", () => {
  const { window, clock, applied, now } = open(fixed);
  const one = holder();
  window.controlled(one);
  equal(window.lend(one, { columns: 80, rows: 30 }), false);
  clock.advance(windowSettle * 2);
  equal([now(), applied, clock.pending], ["100x24", [], 0]);
});

test("under follow, the holder's size applies after the wait", () => {
  const { window, clock, applied, now } = open(follow);
  const one = holder();
  window.controlled(one);
  equal(window.lend(one, { columns: 80, rows: 30 }), true);
  clock.advance(windowSettle - 1);
  equal([now(), applied], ["100x24", []]);
  clock.advance(1);
  equal([now(), applied], ["80x30 lent", ["80x30 lent"]]);
});

test("a burst of sizes applies only the last, once it is still", () => {
  const { window, clock, applied } = open(follow);
  const one = holder();
  window.controlled(one);
  for (let columns = 60; columns <= 90; columns += 5) {
    window.lend(one, { columns, rows: 30 });
    clock.advance(windowSettle / 2);
  }
  equal(applied, []);
  clock.advance(windowSettle);
  equal(applied, ["90x30 lent"]);
});

test("a burst that ends where it began changes nothing", () => {
  const { window, clock, applied } = open(follow);
  const one = holder();
  window.controlled(one);
  window.lend(one, { columns: 80, rows: 30 });
  clock.advance(windowSettle);
  window.lend(one, { columns: 70, rows: 30 });
  window.lend(one, { columns: 80, rows: 30 });
  clock.advance(windowSettle * 2);
  equal([applied, clock.pending], [["80x30 lent"], 0]);
});

test("a small size is raised to the floor, in each direction", () => {
  const { window, clock, applied } = open(follow);
  const one = holder();
  window.controlled(one);
  for (const [columns, rows] of [
    [30, 5],
    [39, 40],
    [120, 9],
    [40, 10],
  ] as const) {
    window.lend(one, { columns, rows });
    clock.advance(windowSettle);
  }
  equal(applied, ["40x10 lent", "40x40 lent", "120x10 lent", "40x10 lent"]);
});

test("a watcher's size is kept, and applies at once when it takes control", () => {
  const { window, clock, applied } = open(follow);
  const [one, two] = [holder(), holder()];
  window.controlled(one);
  window.lend(one, { columns: 80, rows: 30 });
  equal(window.lend(two, { columns: 50, rows: 20 }), false);
  clock.advance(windowSettle);
  equal(applied, ["80x30 lent"]);
  window.controlled(two);
  equal(applied, ["80x30 lent", "50x20 lent"]);
  equal(clock.pending, 0);
});

test("control passing to one that lent nothing restores the preset after the wait", () => {
  const { window, clock, applied } = open(follow);
  const [one, two] = [holder(), holder()];
  window.controlled(one);
  window.lend(one, { columns: 80, rows: 30 });
  clock.advance(windowSettle);
  window.controlled(two);
  equal(applied, ["80x30 lent"]);
  clock.advance(windowSettle);
  equal(applied, ["80x30 lent", "100x24"]);
});

test("ending control, withdrawing or leaving restores the preset", () => {
  for (const end of ["release", "withdraw", "forget"] as const) {
    const { window, clock, applied } = open(follow);
    const one = holder();
    window.controlled(one);
    window.lend(one, { columns: 80, rows: 30 });
    clock.advance(windowSettle);
    if (end === "release") window.controlled(undefined);
    else if (end === "withdraw") equal(window.lend(one, undefined), true);
    else window.forget(one);
    clock.advance(windowSettle);
    equal(applied, ["80x30 lent", "100x24"], end);
  }
});

test("a lent size equal to the preset is still marked as lent", () => {
  const { window, clock, applied } = open(follow);
  const one = holder();
  window.controlled(one);
  window.lend(one, { columns: 100, rows: 24 });
  clock.advance(windowSettle);
  equal(applied, ["100x24 lent"]);
});

test("closing stops a change that is waiting", () => {
  const { window, clock, applied } = open(follow);
  const one = holder();
  window.controlled(one);
  window.lend(one, { columns: 80, rows: 30 });
  window.close();
  clock.advance(windowSettle);
  equal([applied, clock.pending], [[], 0]);
});

await runSuite();
