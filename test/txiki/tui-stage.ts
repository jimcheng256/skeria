import "../../src/tui/setup.ts";
import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { plainList } from "../../src/tui/styles.ts";
import type { VirtualList } from "../../src/tui/virtual-list.ts";
import { RecordingTerminal } from "./recording-terminal.ts";

/** A row as it looks, without styles. */
export const unstyled = (line: string) =>
  // eslint-disable-next-line no-control-regex
  line.replace(/\u001b(\[[\d;]*m|\]8;;\u0007)/g, "").trimEnd();

/** A list above a composer, on a pretend terminal. */
export function stage(list: VirtualList, columns: number, rows: number) {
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
  const editor = new Editor(tui, {
    borderColor: (text) => text,
    selectList: plainList,
  });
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
    /** What is shown of the list. */
    shown: () =>
      tui.getScreenLines().slice(0, scroll.viewportHeight).map(unstyled),
  };
}
