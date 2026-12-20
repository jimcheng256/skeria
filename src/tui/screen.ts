/* Output above a composer in a real terminal, and leaving it safely. */
import { onUncaught } from "./setup.ts";
import type { Component } from "@earendil-works/pi-tui";
import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { truncateToWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { dim, plainList } from "./styles.ts";
import { ScreenTerminal } from "./terminal.ts";
import { VirtualList } from "./virtual-list.ts";

/** How many of the newest entries are kept wrapped. */
const wrappedEntries = 3_000;

/** How long to wait for a terminal that may be gone. */
const restoreMilliseconds = 500;

/** The program was told to stop by a signal. The terminal is as before. */
export class Interrupted extends Error {
  override name = "Interrupted";
  /** What a shell reports for a program that the signal ended. */
  readonly exitCode: number;

  constructor(signal: string, number: number) {
    super(`stopped by ${signal}`);
    this.exitCode = 128 + number;
  }
}

export interface Screen {
  readonly tui: TuiAltScreen;
  readonly list: VirtualList;
  readonly scroll: ScrollView;
  readonly editor: Editor;
  /**
   * Settles once the terminal is as it was before. Rejects with what went
   * wrong, or with Interrupted.
   */
  readonly closed: Promise<void>;
  /** Put something else in the place of the composer, or the composer again. */
  compose(component: Component): void;
  draw(): void;
  /** Restore the terminal. Does nothing after the first time. */
  close(error?: Error): void;
}

/** Take over the terminal. `status` gives the line above the composer. */
export function openScreen(status: (screen: Screen) => string): Screen {
  const closing = Promise.withResolvers<undefined>();
  // Whoever opened the screen may not be waiting for it yet.
  closing.promise.catch(() => undefined);
  let isClosing = false;
  const close = (error?: Error) => {
    if (isClosing) return;
    isClosing = true;
    try {
      list.dispose();
      // Pi TUI would print the whole list again after leaving its screen.
      tui.stop({ preserveScreen: true });
    } finally {
      const limit = new Promise((resolve) =>
        setTimeout(resolve, restoreMilliseconds),
      );
      void Promise.race([terminal.flushed, limit]).then(() => {
        if (error === undefined) closing.resolve(undefined);
        else closing.reject(error);
      });
    }
  };
  const crash = (error: unknown) => {
    close(error instanceof Error ? error : new Error(String(error)));
  };

  const terminal = new ScreenTerminal(() => {
    close();
  }, crash);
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
  const list = new VirtualList(wrappedEntries);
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
  const editor = new Editor(tui, { borderColor: dim, selectList: plainList });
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
    tui,
    list,
    scroll,
    editor,
    closed: closing.promise,
    compose,
    draw,
    close,
  };

  onUncaught(crash);
  for (const [signal, number] of [
    ["SIGHUP", 1],
    ["SIGINT", 2],
    ["SIGTERM", 15],
  ] as const)
    tjs.addSignalListener(signal, () => {
      close(new Interrupted(signal, number));
    });
  compose(editor);
  return screen;
}
