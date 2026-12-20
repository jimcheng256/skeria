import "../setup.ts";
import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { RecordingTerminal } from "../recording-terminal.ts";
import type { OutputList } from "./list.ts";

const same = (text: string) => text;

/** A list above a composer, on a pretend terminal. */
export function stage(list: OutputList, columns: number, rows: number) {
  const terminal = new RecordingTerminal(columns, rows);
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true });
  const scroll = new ScrollView(list, {
    follow: "end",
    primary: true,
    scrollbar: "hidden",
  });
  list.attach({
    scroll,
    rows: () => terminal.rows,
    draw: () => {
      tui.requestRender();
    },
  });
  const selectList = {
    selectedPrefix: same,
    selectedText: same,
    description: same,
    scrollInfo: same,
    noMatch: same,
  };
  const editor = new Editor(tui, { borderColor: same, selectList });
  tui.setLayoutRoot(
    new VStack([
      { component: scroll, basis: 0, grow: 1 },
      { component: editor, shrink: 0 },
    ]),
  );
  tui.setFocus(editor);
  tui.start();
  return {
    terminal,
    tui,
    scroll,
    editor,
    /** What is shown of the list, without styles. */
    shown: () =>
      tui
        .getScreenLines()
        .slice(0, scroll.viewportHeight)
        // eslint-disable-next-line no-control-regex
        .map((line) =>
          line.replace(/\u001b(\[[\d;]*m|\]8;;\u0007)/g, "").trimEnd(),
        ),
  };
}
