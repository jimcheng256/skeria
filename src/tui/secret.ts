import type { Component, Focusable } from "@earendil-works/pi-tui";
import {
  decodePrintableKey,
  matchesKey,
} from "@earendil-works/pi-tui/dist/keys.js";
import { CURSOR_MARKER } from "@earendil-works/pi-tui/dist/tui.js";
import { truncateToWidth } from "@earendil-works/pi-tui/dist/utils.js";
import { dim } from "./styles.ts";

/** Takes the composer's place while the game hides what is typed. */
export class Secret implements Component, Focusable {
  focused = false;
  onSubmit: (text: string) => void = () => undefined;
  readonly #draw: () => void;
  #typed: string[] = [];

  constructor(draw: () => void) {
    this.#draw = draw;
  }

  get isEmpty(): boolean {
    return this.#typed.length === 0;
  }

  clear(): void {
    this.#typed = [];
    this.#draw();
  }

  handleInput(key: string): void {
    // eslint-disable-next-line no-control-regex
    const pasted = /^\u001b\[200~([^]*)\u001b\[201~$/.exec(key)?.[1];
    const printable = decodePrintableKey(key) ?? (key >= " " ? key : undefined);
    if (matchesKey(key, "enter")) {
      const text = this.#typed.join("");
      this.#typed = [];
      this.onSubmit(text);
    } else if (matchesKey(key, "backspace")) this.#typed.pop();
    else if (matchesKey(key, "ctrl+u")) this.#typed = [];
    else if (pasted !== undefined)
      this.#typed.push(...Array.from(pasted.split(/[\r\n]/)[0] ?? ""));
    else if (
      printable !== undefined &&
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u001f\u007f]/.test(printable)
    )
      this.#typed.push(...Array.from(printable));
    this.#draw();
  }

  render(width: number): string[] {
    const edge = dim("─".repeat(width));
    const cursor = this.focused ? `${CURSOR_MARKER}\u001b[7m \u001b[27m` : "";
    const dots = "•".repeat(
      Math.min(this.#typed.length, Math.max(0, width - 10)),
    );
    return [
      edge,
      truncateToWidth(`${dim("hidden: ")}${dots}${cursor}`, width),
      edge,
    ];
  }

  invalidate(): void {
    // Nothing is remembered.
  }
}
