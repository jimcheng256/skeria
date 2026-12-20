/*
 * Pi TUI's composer below our virtual list, in a real terminal, with made-up
 * output. Nothing is sent anywhere.
 *
 *     try-it [ENTRIES] [LINES-PER-SECOND]
 */
import { onUncaught } from "./setup.ts";
import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { truncateToWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { Samples } from "./lists/samples.ts";
import { VirtualList } from "./lists/virtual-list.ts";
import { TxikiTerminal, txiki } from "./txiki-terminal.ts";

const same = (text: string) => text;
const dim = (text: string) => `\u001b[2m${text}\u001b[22m`;
const print = async (text: string, to: "stdout" | "stderr") => {
  const { [to]: stream } = txiki as unknown as Record<string, WritableStream>;
  const writer = stream?.getWriter();
  await writer?.write(new TextEncoder().encode(`${text}\n`));
};

const [entries = 1_000, rate = 5] = txiki.args
  .slice(1)
  .map(Number)
  .filter((value) => Number.isInteger(value) && value >= 0);
if (!txiki.stdin.isTerminal || !txiki.stdout.isTerminal) {
  await print("try-it needs a terminal", "stderr");
  txiki.exit(64);
}

let isLeaving = false;
/** Restore the terminal, and then leave. */
function leave(code: number, message?: string): void {
  if (isLeaving) return;
  isLeaving = true;
  clearInterval(feed);
  list.dispose();
  try {
    // Pi TUI would print the whole list again after leaving its screen.
    tui.stop({ preserveScreen: true });
  } finally {
    // Do not wait forever for a terminal that is gone.
    const limit = new Promise((done) => setTimeout(done, 500));
    if (message !== undefined) terminal.write(`${message}\r\n`);
    void Promise.race([terminal.flushed, limit]).then(() => txiki.exit(code));
  }
}
const crash = (error: unknown) => {
  const text =
    error instanceof Error
      ? `${String(error)}\n${error.stack ?? ""}`
      : String(error);
  leave(1, `try-it stopped: ${text.trimEnd().replaceAll("\n", "\r\n")}`);
};
onUncaught(crash);

const terminal = new TxikiTerminal(() => {
  leave(0);
}, crash);
for (const [signal, number] of [
  ["SIGHUP", 1],
  ["SIGINT", 2],
  ["SIGTERM", 15],
] as const)
  txiki.addSignalListener(signal, () => {
    leave(128 + number);
  });

const tui = new TuiAltScreen(terminal, false, undefined, {
  mouse: true,
  scrollToEndIndicator: () => "\u001b[7m newest below: ctrl+end \u001b[27m",
  copySelection: (text) => {
    // The terminal decides whether a program may set the clipboard.
    const bytes = new TextEncoder().encode(text);
    const base64 = btoa(
      Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
    );
    terminal.write(`\u001b]52;c;${base64}\u0007`);
    return Promise.resolve(true);
  },
});

const samples = new Samples(Date.now() % 100_000);
const list = new VirtualList(3_000);
let count = 0;
let seq = 1_000_000;
const add = (text?: string) => {
  list.add(text === undefined ? samples.next() : { seq: ++seq, text });
  count++;
};
const scroll = new ScrollView(list, {
  follow: "end",
  primary: true,
  scrollbar: "auto",
});
list.attach({
  scroll,
  rows: () => terminal.rows,
  draw: () => {
    tui.requestRender();
  },
});

let linesPerSecond = rate;
let owed = 0;
const tick = 50;
const feed = setInterval(() => {
  owed += (linesPerSecond * tick) / 1_000;
  if (owed < 1) return;
  for (; owed >= 1; owed--) add();
  tui.requestRender();
}, tick);

const status = {
  render: (width: number) => [
    truncateToWidth(
      dim(
        `${count} entries, ${linesPerSecond} lines a second, ${scroll.isFollowingEnd ? "at the end" : "scrolled back"}. /help for help`,
      ),
      width,
    ),
  ],
  invalidate: () => undefined,
};
const selectList = {
  selectedPrefix: same,
  selectedText: same,
  description: same,
  scrollInfo: same,
  noMatch: same,
};
const editor = new Editor(tui, { borderColor: dim, selectList });
tui.setLayoutRoot(
  new VStack([
    { component: scroll, basis: 0, grow: 1 },
    { component: status, shrink: 0 },
    { component: editor, shrink: 0 },
  ]),
);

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
tui.setFocus(editor);
tui.start();
