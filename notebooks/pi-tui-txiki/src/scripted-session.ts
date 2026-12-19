/*
 * Drives Pi TUI through a short session and prints what it wrote at each step,
 * one JSON line each. The output must be the same in Node and in txiki.js.
 */
import "./setup.ts";
import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { Text } from "@earendil-works/pi-tui/dist/components/text.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { Container } from "@earendil-works/pi-tui/dist/tui.js";
import { RecordingTerminal } from "./recording-terminal.ts";

const same = (text: string) => text;
const dim = (text: string) => `\u001b[2m${text}\u001b[0m`;

const terminal = new RecordingTerminal(40, 12);
const copied: string[] = [];
const tui = new TuiAltScreen(terminal, false, undefined, {
  mouse: true,
  scrollToEndIndicator: () => " newest ",
  // Without this, Pi TUI needs Buffer to copy.
  copySelection: (text) => {
    copied.push(text);
    return Promise.resolve(true);
  },
});
const output = new Container();
const add = (text: string) => {
  output.addChild(new Text(text, 0, 0));
};
const scroll = new ScrollView(output, {
  follow: "end",
  primary: true,
  scrollbar: "auto",
});
const editor = new Editor(tui, {
  borderColor: dim,
  selectList: {
    selectedPrefix: same,
    selectedText: same,
    description: same,
    scrollInfo: same,
    noMatch: same,
  },
});
const sent: string[] = [];
editor.onSubmit = (text) => {
  sent.push(text);
  editor.addToHistory(text);
  add(`> ${text}`);
};
tui.setLayoutRoot(
  new VStack([
    { component: scroll, basis: 0, grow: 1 },
    { component: editor, shrink: 0 },
  ]),
);
tui.setFocus(editor);

const mouse = (button: number, x: number, y: number, end = "M") =>
  `\u001b[<${button};${x};${y}${end}`;
const steps: [string, () => void][] = [
  [
    "start",
    () => {
      for (let line = 1; line <= 30; line++) add(`Line ${line}`);
      tui.start();
    },
  ],
  [
    "long, colored and wide output",
    () => {
      add(
        "\u001b[32mNorth Road\u001b[0m runs between low stone walls, and then on towards the hills.",
      );
      add("Café 市場 👩‍👩‍👧 🇨🇦 ┌──┐");
      tui.requestRender();
    },
  ],
  [
    "typing",
    () => {
      for (const key of "say héllo 👋🏽 there") terminal.type(key);
    },
  ],
  ["delete a word", () => terminal.type("\u0017")],
  ["word left, then insert", () => terminal.type("\u001bb")],
  ["insert", () => terminal.type("X")],
  ["output while typing", () => (add("It rains."), tui.requestRender())],
  ["paste", () => terminal.type("\u001b[200~ pasted text\u001b[201~")],
  ["enter", () => terminal.type("\r")],
  ["history", () => terminal.type("\u001b[A")],
  ["page up", () => terminal.type("\u001b[5~")],
  ["output while scrolled back", () => (add("It stops."), tui.requestRender())],
  ["wheel up", () => terminal.type(mouse(64, 5, 3))],
  [
    "select with the mouse",
    () => {
      terminal.type(mouse(0, 1, 2));
      terminal.type(mouse(32, 7, 2));
      terminal.type(mouse(0, 7, 2, "m"));
    },
  ],
  ["narrower", () => terminal.resize(24, 10)],
  ["wider", () => terminal.resize(60, 14)],
  ["stop", () => tui.stop()],
];

const report: string[] = [];
for (const [step, run] of steps) {
  terminal.written = "";
  run();
  // Longer than the pause between two frames, and than the messages that fade.
  await new Promise((done) => setTimeout(done, 80));
  report.push(
    JSON.stringify({
      step,
      written: terminal.written,
      screen: tui.getScreenLines(),
    }),
  );
}
report.push(JSON.stringify({ sent, copied }));
console.log(report.join("\n"));
