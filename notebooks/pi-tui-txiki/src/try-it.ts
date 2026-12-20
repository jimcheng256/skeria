/*
 * Pi TUI's composer below our virtual list, in a real terminal, with made-up
 * output. Nothing is sent anywhere.
 *
 *     try-it [ENTRIES] [LINES-PER-SECOND]
 */
import { openScreen, dim } from "./screen.ts";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import { Samples } from "./lists/samples.ts";
import { txiki } from "./txiki-terminal.ts";

const [entries = 1_000, rate = 5] = txiki.args
  .slice(1)
  .map(Number)
  .filter((value) => Number.isInteger(value) && value >= 0);

let count = 0;
let linesPerSecond = rate;
const screen = await openScreen(
  "try-it",
  ({ scroll }) =>
    `${count} entries, ${linesPerSecond} lines a second, ${scroll.isFollowingEnd ? "at the end" : "scrolled back"}. /help for help`,
  () => {
    clearInterval(feed);
  },
);
const { terminal, tui, list, scroll, editor, leave } = screen;

const samples = new Samples(Date.now() % 100_000);
let seq = 1_000_000;
const add = (text?: string) => {
  list.add(text === undefined ? samples.next() : { seq: ++seq, text });
  count++;
};
let owed = 0;
const tick = 50;
const feed = setInterval(() => {
  owed += (linesPerSecond * tick) / 1_000;
  if (owed < 1) return;
  for (; owed >= 1; owed--) add();
  tui.requestRender();
}, tick);

const summary = () => {
  const times = terminal.delays.toSorted((a, b) => a - b);
  const at = (part: number) =>
    (times[Math.floor(times.length * part)] ?? 0).toFixed(1);
  return `${times.length} keys. From a key to the end of drawing: middle ${at(0.5)} ms, 99% within ${at(0.99)} ms`;
};
const fail = (how: string) => {
  const error = new Error("a failure that was asked for");
  if (how === "promise") void Promise.reject(error);
  else if (how === "microtask")
    queueMicrotask(() => {
      throw error;
    });
  else if (how === "timer")
    setTimeout(() => {
      throw error;
    }, 1);
  else throw error;
};
const commands: Record<string, (value: string) => void> = {
  "/help": () => {
    for (const line of [
      "/rate N      lines a second, 0 to stop",
      "/burst N     add many lines at once",
      "/stats       how fast keys appear",
      "/fail HOW    stop with an error: timer, microtask, promise or input",
      "/quit        or ctrl+c with nothing typed",
      "page up and page down, the wheel, ctrl+home and ctrl+end scroll",
      "drag to select and copy, ctrl+shift+f to search, shift+enter for a new line",
    ])
      add(dim(line));
  },
  "/rate": (value) => {
    linesPerSecond = Math.min(10_000, Math.max(0, Number(value) || 0));
  },
  "/burst": (value) => {
    for (let left = Math.min(50_000, Number(value) || 1_000); left > 0; left--)
      add();
  },
  "/stats": () => {
    add(dim(summary()));
  },
  "/fail": fail,
  "/quit": () => {
    leave(0, summary());
  },
};
editor.onSubmit = (text) => {
  const [name = "", value = ""] = text.trim().split(/\s+/u);
  if (text !== "") editor.addToHistory(text);
  const command = commands[name];
  if (command !== undefined) command(value);
  else for (const line of text.split("\n")) add(`\u001b[1m> ${line}\u001b[22m`);
  scroll.scrollToEnd();
  tui.requestRender();
};
tui.addInputListener((key) => {
  if (!matchesKey(key, "ctrl+c") && !matchesKey(key, "ctrl+d")) return;
  if (editor.getText() === "") leave(0, summary());
  else if (matchesKey(key, "ctrl+c")) editor.setText("");
  else return;
  tui.requestRender();
  return { consume: true };
});

for (let left = entries; left > 0; left--) add();
tui.start();
