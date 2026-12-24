/*
 * A look at the pinned block of activities, over text that scrolls. All of it
 * is made up: there is no kernel, session or game. Kept for reference, and no
 * part of ske. The bar was chosen.
 *
 *   node notebooks/activity-look/look.ts           in a terminal
 *   node notebooks/activity-look/look.ts --print   all looks and states, once
 */
import type { Component } from "@earendil-works/pi-tui";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { ProcessTerminal } from "@earendil-works/pi-tui/dist/terminal.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { truncateToWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { VirtualList } from "../../src/tui/virtual-list.ts";
import { dim, drawBlock, looks, type Activity } from "./block.ts";

const total = 37;
const route = (done: number, changes: Partial<Activity> = {}): Activity => ({
  id: 1,
  client: "mapper",
  title: "Route to the mill",
  state: "running",
  progress: { done, total, unit: "steps" },
  fields: [
    { label: "From", value: "the plains" },
    { label: "In", value: done < 20 ? "the river valley" : "the old forest" },
  ],
  text: `Next: go ${total - done}n`,
  ...changes,
});
const watch = (kills: number): Activity => ({
  id: 2,
  client: "herbalist",
  title: "Gathering herbs",
  state: "running",
  progress: { done: kills, unit: "found" },
  fields: [{ label: "Looking for", value: "moss, sage" }],
  text: "Searching the undergrowth",
});
const lost = route(14, {
  state: "attention",
  text: "You left the way. Looking for a new one",
});
const door = route(24, { state: "waiting", text: "Open the door first" });
const paused = route(20, {
  state: "paused",
  text: "You took control. /go to continue",
});

if (process.argv.includes("--print")) {
  for (const look of looks) {
    console.log(`\n=== ${look}`);
    for (const states of [
      [route(23)],
      [lost],
      [door],
      [paused],
      [watch(3), route(23)],
      [watch(3), watch(4), watch(5), route(23)],
    ])
      console.log(`${drawBlock(states, 72, 40, look).join("\n")}\n`);
  }
  console.log("=== small screen");
  console.log(drawBlock([watch(3), door], 60, 14, "frame").join("\n"));
  console.log("\n=== narrow");
  console.log(drawBlock([route(23)], 34, 40, "frame").join("\n"));
  process.exit();
}

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true });
const list = new VirtualList(500);
const scroll = new ScrollView(list, { follow: "end", primary: true });
const draw = () => {
  tui.requestRender();
};
list.attach({ scroll, rows: () => terminal.rows, draw });

let look = 0;
let done = 0;
let isRunning = true;
let isFast = false;
let special: Activity | undefined;
let hasRoute = true;
let herbs: number | undefined;
let hint = "";

const current = () => [
  ...(herbs === undefined ? [] : [watch(herbs)]),
  ...(hasRoute ? [special ?? route(done)] : []),
];
const row = (render: (width: number) => string[]): Component => ({
  render,
  invalidate: () => undefined,
});
const say = (text: string) => {
  list.add({ text });
};
const end = (summary: string) => {
  if (!hasRoute) return;
  hasRoute = false;
  special = undefined;
  say(dim(`-- Route to the mill: ${summary}`));
};

const keys = () =>
  `${looks[look] ?? ""} · l look · 1 lost · 2 door · 3 paused · 4 second one · 5 stop · 0 again · f faster · space hold · q quit`;
tui.setLayoutRoot(
  new VStack([
    { component: row(() => []), basis: 0, grow: 1 },
    { component: scroll, basis: "auto", shrink: 1 },
    {
      component: row((width) =>
        drawBlock(current(), width, terminal.rows, looks[look] ?? "frame"),
      ),
      shrink: 0,
    },
    {
      component: row((width) => [
        truncateToWidth(dim(`mock-up · in control${hint}`), width),
        dim("─".repeat(width)),
        truncateToWidth(" ", width),
        dim("─".repeat(width)),
        truncateToWidth(dim(keys()), width),
      ]),
      shrink: 0,
    },
  ]),
);

const places = [
  "A plain near a river",
  "A muddy bank",
  "Under old oaks",
  "A clearing",
];
let ticks = 0;
const tick = () => {
  if (isRunning) {
    ticks++;
    if (hasRoute && special === undefined) {
      done++;
      say("You walk northward.");
      say(
        `\u001b[1m${places[ticks % places.length] ?? ""}\u001b[22m  [n, ne, e, s, w]`,
      );
      if (done >= total) end(`arrived, ${total} steps`);
    } else if (ticks % 3 === 0) say("A crow calls somewhere in the distance.");
    if (herbs !== undefined && ticks % 4 === 0) herbs++;
    draw();
  }
  timer = setTimeout(tick, isFast ? 60 : 700);
};
let timer = setTimeout(tick, 700);

const quit = () => {
  clearTimeout(timer);
  list.dispose();
  tui.stop({ preserveScreen: true });
  process.exit();
};
const toggle = (activity: Activity) => {
  if (!hasRoute) return;
  special = special?.text === activity.text ? undefined : activity;
};
const actions: Record<string, () => void> = {
  l: () => (look = (look + 1) % looks.length),
  "1": () => {
    toggle({ ...lost, progress: route(done).progress });
  },
  "2": () => {
    toggle({ ...door, progress: route(done).progress });
  },
  "3": () => {
    toggle({ ...paused, progress: route(done).progress });
  },
  "4": () => (herbs = herbs === undefined ? 0 : undefined),
  "5": () => {
    end(`stopped by the player, ${total - done} steps before the end`);
  },
  "0": () => {
    done = 0;
    special = undefined;
    hasRoute = true;
  },
  f: () => (isFast = !isFast),
  " ": () => {
    isRunning = !isRunning;
    hint = isRunning ? "" : " · held";
  },
  q: quit,
  "\u0003": quit,
};
tui.addInputListener((data) => {
  const action = actions[data];
  if (action === undefined) return undefined;
  action();
  draw();
  return { consume: true };
});
for (let i = 0; i < 30; i++) say(`${places[i % places.length] ?? ""}  [n, s]`);
tui.start();
draw();
