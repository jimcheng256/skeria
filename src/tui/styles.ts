import type { SelectListTheme } from "@earendil-works/pi-tui/dist/components/select-list.js";

export const dim = (text: string) => `\u001b[2m${text}\u001b[22m`;

export const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;

const same = (text: string) => text;

export const menuList: SelectListTheme = {
  selectedPrefix: same,
  selectedText: bold,
  description: dim,
  scrollInfo: dim,
  noMatch: dim,
};
