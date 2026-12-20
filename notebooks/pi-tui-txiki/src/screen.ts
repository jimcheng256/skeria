/* A list above a composer in a real terminal, and leaving it safely. */
import { onUncaught } from "./setup.ts";
import type { Component } from "@earendil-works/pi-tui";
import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { truncateToWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { VirtualList } from "./lists/virtual-list.ts";
import { TxikiTerminal, txiki } from "./txiki-terminal.ts";

const same = (text: string) => text;
export const dim = (text: string) => `\u001b[2m${text}\u001b[22m`;

/** Say something without the screen, and leave. */
export async function refuse(text: string, code: number): Promise<never> {
  const { stderr } = txiki as unknown as {
    stderr: WritableStream<Uint8Array>;
  };
  await stderr.getWriter().write(new TextEncoder().encode(`${text}\n`));
  return txiki.exit(code);
}

export interface Screen {
  readonly terminal: TxikiTerminal;
  readonly tui: TuiAltScreen;
  readonly list: VirtualList;
  readonly scroll: ScrollView;
  readonly editor: Editor;
  /** Put something else in the place of the composer, or the composer again. */
  compose(component: Component): void;
  draw(): void;
  /** Restore the terminal, and then leave the program. */
  leave(code: number, message?: string): void;
}

export async function openScreen(
  program: string,
  status: (screen: Screen) => string,
  onLeave: () => void,
): Promise<Screen> {
  if (!txiki.stdin.isTerminal || !txiki.stdout.isTerminal)
    await refuse(`${program} needs a terminal`, 64);

  let isLeaving = false;
  const leave = (code: number, message?: string) => {
    if (isLeaving) return;
    isLeaving = true;
    try {
      onLeave();
      list.dispose();
      // Pi TUI would print the whole list again after leaving its screen.
      tui.stop({ preserveScreen: true });
    } finally {
      // Do not wait forever for a terminal that is gone.
      const limit = new Promise((done) => setTimeout(done, 500));
      if (message !== undefined) terminal.write(`${message}\r\n`);
      void Promise.race([terminal.flushed, limit]).then(() => txiki.exit(code));
    }
  };
  const crash = (error: unknown) => {
    const text =
      error instanceof Error
        ? `${String(error)}\n${error.stack ?? ""}`
        : String(error);
    leave(1, `${program} stopped: ${text.trimEnd().replaceAll("\n", "\r\n")}`);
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
    scrollToEndIndicator: () => {
      const label = " newest below: ctrl+end ";
      // A terminal may draw an emoji before it with another width than Pi TUI
      // expects, as Terminal.app does. So go to the column that Pi TUI wants.
      const column = Math.floor((terminal.columns - label.length) / 2) + 1;
      return `\u001b[${column}G\u001b[7m${label}\u001b[27m`;
    },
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
  const list = new VirtualList(3_000);
  const scroll = new ScrollView(list, {
    follow: "end",
    primary: true,
    scrollbar: "auto",
    // The row before it may be drawn with another width, as for the label.
    scrollbarThumbStyle: (text) =>
      `\u001b[${terminal.columns}G\u001b[37m${text}\u001b[39m`,
  });
  const draw = () => {
    tui.requestRender();
  };
  list.attach({ scroll, rows: () => terminal.rows, draw });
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
  // A selection outside of the list is kept as rows of the screen, so it must
  // end before something else moves into them.
  editor.onChange = () => {
    tui.resetTextSelection();
  };
  const line: Component = {
    render: (width) => [truncateToWidth(dim(status(screen)), width)],
    invalidate: () => undefined,
  };
  const compose = (component: Component) => {
    tui.resetTextSelection();
    tui.setLayoutRoot(
      new VStack([
        { component: scroll, basis: 0, grow: 1 },
        { component: line, shrink: 0 },
        { component, shrink: 0 },
      ]),
    );
    tui.setFocus(component);
    draw();
  };
  const screen: Screen = {
    terminal,
    tui,
    list,
    scroll,
    editor,
    compose,
    draw,
    leave,
  };
  compose(editor);
  return screen;
}
