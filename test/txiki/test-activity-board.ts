import "../../src/tui/setup.ts";
import type { ActivityStatus, SessionEvent } from "../../src/session/event.ts";
import { ActivityBoard } from "../../src/tui/activity-board.ts";
import { equal, runSuite, test } from "./suite.ts";
import { unstyled } from "./tui-stage.ts";

const client = { number: 4, name: "mapper" };
const route: ActivityStatus = {
  title: "Route to Togrek",
  state: "running",
  progress: { done: 23, total: 37, unit: "steps" },
  fields: [{ label: "From", value: "the plains" }],
  text: "Next: go ne",
};

const event = (seq: number, fields: object) =>
  ({ seq, time: 0, client, ...fields }) as unknown as SessionEvent;
const started = (seq: number, status: ActivityStatus) =>
  event(seq, { kind: "activity", type: "route", status });
const updated = (activity: number, status: ActivityStatus) =>
  event(100, { kind: "activity-updated", activity, status });
const asked = (activity: number) =>
  event(101, { kind: "activity-stop", activity });
const ended = (activity: number) =>
  event(102, { kind: "activity-ended", activity, title: "", outcome: "done" });

function board(...events: SessionEvent[]) {
  const board = new ActivityBoard(false);
  for (const event of events) board.observe(event);
  return board;
}

const rows = (board: ActivityBoard, width = 44, screenRows = 30) =>
  board.draw(width, screenRows).map((row) => unstyled(row).trimEnd());

test("an activity takes three rows until it ends", () => {
  const one = board(started(5, route));
  equal(rows(one), [
    "▌ Route to Togrek                     mapper",
    "▌ 23 of 37 steps · From the plains",
    "▌ Next: go ne",
  ]);
  one.observe(asked(5));
  equal(rows(one)[0], "▌ Route to Togrek          stopping · mapper");
  // It keeps its height, so that the output does not move.
  one.observe(updated(5, { title: "Resting", state: "paused" }));
  equal(rows(one), ["▌ ‖ Resting                stopping · mapper", "▌", "▌"]);
  one.observe(ended(5));
  equal(rows(one), []);
});

test("an activity with only a title takes one row", () => {
  equal(rows(board(started(5, { title: "Resting", state: "waiting" }))), [
    "▌ ? Resting                           mapper",
  ]);
});

test("the one whose state changed last is shown in full", () => {
  const several = board(
    started(5, route),
    started(6, { title: "Counting", state: "running" }),
  );
  equal(rows(several), [
    "▪ Route to Togrek · 23 of 37 steps",
    "▌ Counting                            mapper",
  ]);
  // Progress alone changes no places.
  several.observe(updated(5, { ...route, progress: { done: 24 } }));
  equal(rows(several)[0], "▪ Route to Togrek · 24");
  several.observe(
    updated(5, { ...route, state: "attention", text: "You left it" }),
  );
  equal(rows(several), [
    "▪ Counting",
    "▌ ! Route to Togrek                   mapper",
    "▌ 23 of 37 steps · From the plains",
    "▌ You left it",
  ]);
  several.observe(started(7, route));
  equal(rows(several)[0], "▪ 2 more running");
  equal(rows(several).length, 4);
});

test("a small screen has one row for all", () => {
  const several = board(started(5, route));
  equal(rows(several, 44, 15), ["▪ Route to Togrek · 23 of 37 steps"]);
  several.observe(started(6, { ...route, state: "waiting" }));
  equal(rows(several, 60, 15), [
    "▪ ? Route to Togrek · 23 of 37 steps · Next: go ne    1 more",
  ]);
  for (const width of [1, 5, 12])
    for (const screenRows of [10, 30])
      for (const row of several.draw(width, screenRows))
        equal(unstyled(row).length <= width, true, `${width}`);
});

test("what is not running is ignored, and a new list replaces all", () => {
  const some = board(updated(5, route), asked(5), ended(5));
  equal(rows(some), []);
  some.observe(started(5, route));
  some.reset([
    { activity: 9, client: { number: 3 }, type: "count", status: route },
  ]);
  equal(rows(some)[0], "▌ Route to Togrek                   client 3");
  some.reset();
  equal(rows(some), []);
});

test("the bar shows the state in color, if there is any", () => {
  const colored = new ActivityBoard(true);
  colored.observe(started(5, { ...route, state: "attention" }));
  equal(colored.draw(44, 30)[0]?.startsWith("\x1b[91m▌\x1b[39m"), true);
});

await runSuite();
