import type { SelectListTheme } from "@earendil-works/pi-tui/dist/components/select-list.js";

export const dim = (text: string) => `\u001b[2m${text}\u001b[22m`;

const same = (text: string) => text;

export const plainList: SelectListTheme = {
  selectedPrefix: same,
  selectedText: same,
  description: same,
  scrollInfo: same,
  noMatch: same,
};
