import { Container } from "@earendil-works/pi-tui/dist/tui.js";
import { wrapEntry, type Entry, type OutputList } from "./list.ts";

/** An entry as Pi TUI expects one: it remembers its own rows. */
class Row {
  readonly #entry: Entry;
  #width = 0;
  #lines: string[] = [];

  constructor(entry: Entry) {
    this.#entry = entry;
  }

  render(width: number): string[] {
    if (width !== this.#width) {
      this.#width = width;
      this.#lines = wrapEntry(this.#entry, width);
    }
    return this.#lines;
  }

  invalidate(): void {
    this.#width = 0;
  }
}

/** List A: Pi TUI's own container, with one component for each entry. */
export class ContainerList extends Container implements OutputList {
  attach(): void {
    // It leaves scrolling to Pi TUI.
  }

  add(entry: Entry): void {
    this.addChild(new Row(entry));
  }
}
