import assert from "node:assert/strict";
import { test } from "node:test";
import { ViewDisplay } from "../examples/view-display.ts";
import { ManualClock } from "./txiki/manual-clock.ts";

function fixture() {
  const clock = new ManualClock();
  const draws: number[] = [],
    states: string[] = [];
  const display = new ViewDisplay(
    (frame) => draws.push(frame.revision),
    (state) => states.push(state),
    clock,
  );
  display.reset("Initializing");
  const update = (revision: number) => {
    display.update({
      revision,
      publisher: "a",
      view: "counter",
      data: revision,
    });
  };
  return { clock, draws, states, display, update };
}

test("a backlog coalesces without postponing draws under continuous traffic", () => {
  const { clock, draws, update } = fixture();
  for (let n = 1; n <= 1000; n++) update(n);
  assert.equal(clock.pending, 1);
  clock.advance(49);
  assert.deepEqual(draws, []);
  update(1001);
  clock.advance(1);
  assert.deepEqual(draws, [1001]);
  for (let n = 1; n <= 100; n++) {
    update(1001 + n);
    clock.advance(1);
  }
  assert.deepEqual(draws, [1001, 1051, 1101]);
  assert.equal(clock.pending, 0);
});

test("queued broadcasts do not renew freshness and confirmation needs no redraw", () => {
  const { clock, draws, states, display, update } = fixture();
  display.confirm(6000);
  clock.advance(5999);
  update(8);
  clock.advance(1);
  assert.deepEqual(states, ["Initializing", "Current", "Stale"]);
  clock.advance(100);
  assert.deepEqual(draws, [8]);
  display.confirm(6000);
  clock.advance(5999);
  display.confirm(6000);
  clock.advance(1);
  assert.deepEqual(states, ["Initializing", "Current", "Stale", "Current"]);
  assert.deepEqual(draws, [8]);
  clock.advance(5999);
  assert.equal(states.at(-1), "Stale");
});

test("resize and disconnect cancel obsolete frames and expiry timers", () => {
  const { clock, draws, states, display, update } = fixture();
  update(1);
  display.confirm(500);
  display.reset("Initializing");
  update(2);
  display.confirm(500);
  display.reset("Unavailable");
  display.reset("Unavailable");
  assert.equal(clock.pending, 0);
  clock.advance(5000);
  assert.deepEqual(draws, []);
  assert.deepEqual(states, [
    "Initializing",
    "Current",
    "Initializing",
    "Current",
    "Unavailable",
  ]);
});
