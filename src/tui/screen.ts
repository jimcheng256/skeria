/* Output above a composer in a real terminal, and leaving it safely. */
import { onUncaught } from "./setup.ts";
import type { Component } from "@earendil-works/pi-tui";
import { SuggestionEditor } from "./suggestion-editor.ts";
import { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { VStack } from "@earendil-works/pi-tui/dist/components/v-stack.js";
import { TuiAltScreen } from "@earendil-works/pi-tui/dist/tui-alt-screen.js";
import { truncateToWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { Interrupted } from "../cli/interrupted.ts";
import { dim, menuList } from "./styles.ts";
import { ScreenTerminal } from "./terminal.ts";
import { VirtualList } from "./virtual-list.ts";

/** How many of the newest entries are kept wrapped. */
const wrappedEntries = 3_000;

/** How long to wait for a terminal that may be gone. */
const restoreMilliseconds = 500;

export interface Screen {
  readonly tui: TuiAltScreen;
  readonly list: VirtualList;
  readonly scroll: ScrollView;
  readonly editor: SuggestionEditor;
  /** Aborted as soon as terminal restoration starts. */
  readonly closing: AbortSignal;
  /**
   * Settles once the terminal is as it was before. Rejects with what went
   * wrong, or with Interrupted.
   */
  readonly closed: Promise<void>;
  /** Gives the line above the composer. */
  status: () => string;
  /** Gives the rows between the output and that line, which can be none. */
  pinned: (width: number, screenRows: number) => string[];
  /** Called each time the terminal changes size. */
  resized: () => void;
  /** Show the output, with the composer or something else below it. */
  compose(component: Component): void;
  /** Show only this. */
  fill(component: Component): void;
  draw(): void;
  /** Restore the terminal. Does nothing after the first time. */
  close(error?: Error): void;
}

/** Take over the terminal, once there is something to show. */
export function openScreen(): Screen {
  const closing = Promise.withResolvers<undefined>();
  const teardown = new AbortController();
  // Whoever opened the screen may not be waiting for it yet.
  closing.promise.catch(() => undefined);
  let isClosing = false;
  const close = (error?: Error) => {
    if (isClosing) return;
    isClosing = true;
    teardown.abort();
    try {
      list.dispose();
      // Pi TUI would print the whole list again after leaving its screen.
      if (hasStarted) tui.stop({ preserveScreen: true });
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
  const editor = new SuggestionEditor(tui, {
    borderColor: dim,
    selectList: menuList,
  });
  // A selection outside of the list is kept as rows of the screen, so it must
  // end before something else moves into them.
  editor.onChange = () => {
    tui.resetTextSelection();
  };
  const line: Component = {
    render: (width) => [truncateToWidth(dim(screen.status()), width)],
    invalidate: () => undefined,
  };
  const pinned: Component = {
    render: (width) => screen.pinned(width, terminal.rows),
    invalidate: () => undefined,
  };
  const outputSpacer: Component = {
    render: () => [],
    invalidate: () => undefined,
  };
  let hasStarted = false;
  const show = (layout: VStack, focus: Component) => {
    if (isClosing) return;
    tui.resetTextSelection();
    tui.setLayoutRoot(layout);
    tui.setFocus(focus);
    if (!hasStarted) tui.start();
    hasStarted = true;
    draw();
  };
  const compose = (component: Component) => {
    show(
      new VStack([
        { component: outputSpacer, basis: 0, grow: 1 },
        { component: scroll, basis: "auto", shrink: 1 },
        { component: pinned, shrink: 0 },
        { component: line, shrink: 0 },
        { component, shrink: 0 },
      ]),
      component,
    );
  };
  const fill = (component: Component) => {
    show(new VStack([{ component, basis: 0, grow: 1 }]), component);
  };
  const screen: Screen = {
    tui,
    list,
    scroll,
    editor,
    closing: teardown.signal,
    closed: closing.promise,
    status: () => "",
    pinned: () => [],
    resized: () => undefined,
    compose,
    fill,
    draw,
    close,
  };

  terminal.onResized = () => {
    screen.resized();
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
  return screen;
}
