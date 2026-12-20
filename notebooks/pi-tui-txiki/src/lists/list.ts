import type { Component } from "@earendil-works/pi-tui";
import type { ScrollView } from "@earendil-works/pi-tui/dist/components/scroll-view.js";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui/dist/utils.js";

/** One event of a session. Many have no text and take no space. */
export interface Entry {
  readonly seq: number;
  readonly text?: string;
}

/** Where a list is shown. */
export interface Place {
  readonly scroll: ScrollView;
  /** At least as many rows as can be visible. */
  readonly rows: () => number;
  /** Ask for a frame, for a change that came without one. */
  readonly draw: () => void;
}

export interface OutputList extends Component {
  attach(place: Place): void;
  add(entry: Entry): void;
}

/** The rows an entry takes. An empty line still takes one. */
export function wrapEntry({ text }: Entry, width: number): string[] {
  if (text === undefined) return [];
  if (text === "") return [""];
  return wrapTextWithAnsi(text.replaceAll("\t", "    "), width);
}
