import { Editor } from "@earendil-works/pi-tui/dist/components/editor.js";
import {
  CURSOR_MARKER,
  renderFakeCursor,
} from "@earendil-works/pi-tui/dist/tui.js";
import {
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui/dist/utils.js";
import { graphemeSegments } from "unicode-segmenter/grapheme";
import { dim } from "./styles.ts";

/** Draw a proposed edit without changing the editor's text or cursor. */
export class SuggestionEditor extends Editor {
  suggestion: string | undefined;

  override render(width: number): string[] {
    const lines = super.render(width);
    const suggestion = this.suggestion;
    if (suggestion === undefined) return lines;
    const draft = this.getText();
    // Tab could wipe out a draft by mistake, so it works only without one.
    const keys = draft === "" ? "Tab or Ctrl+Y" : "Ctrl+Y";
    const cursor = this.getCursor();
    if (
      cursor.line === 0 &&
      cursor.col === draft.length &&
      suggestion.startsWith(draft)
    ) {
      const suffix = suggestion.slice(draft.length);
      const row = lines.findIndex((line) => line.includes(CURSOR_MARKER));
      const line = lines[row];
      if (line !== undefined && suffix !== "") {
        const before = line.slice(0, line.indexOf(CURSOR_MARKER));
        const padding = width - visibleWidth(before) - visibleWidth(suffix);
        const first = [...graphemeSegments(suffix)][0];
        if (padding >= 0 && first !== undefined) {
          lines[row] =
            before +
            CURSOR_MARKER +
            renderFakeCursor(dim(first.segment)) +
            dim(suffix.slice(first.segment.length)) +
            " ".repeat(padding);
          return [
            truncateToWidth(dim(`${keys} accepts suggestion`), width),
            ...lines,
          ];
        }
      }
    }
    return [
      truncateToWidth(
        dim(
          draft === ""
            ? `${keys} accepts: ${suggestion}`
            : `${keys} to replace: ${suggestion}`,
        ),
        width,
      ),
      ...lines,
    ];
  }
}
