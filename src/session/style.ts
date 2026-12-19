/** 0 to 255 in the terminal's palette, or an exact color such as "#ff8700". */
export type Color = number | string;

export type Underline = "single" | "double" | "curly" | "dotted" | "dashed";

/** How text looks. A property that is absent is off or the default. */
export interface Style {
  readonly bold?: true;
  readonly faint?: true;
  readonly italic?: true;
  readonly underline?: Underline;
  readonly blink?: true;
  readonly inverse?: true;
  readonly hidden?: true;
  readonly strike?: true;
  readonly foreground?: Color;
  readonly background?: Color;
}

export const plain: Style = {};

const underlines: readonly (Underline | undefined)[] = [
  undefined,
  "single",
  "double",
  "curly",
  "dotted",
  "dashed",
];

type Change = { readonly [Key in keyof Style]: Style[Key] | undefined };

/** Codes that only set or clear properties. */
const changes = new Map<number, Change>([
  [1, { bold: true }],
  [2, { faint: true }],
  [3, { italic: true }],
  [4, { underline: "single" }],
  [5, { blink: true }],
  [6, { blink: true }],
  [7, { inverse: true }],
  [8, { hidden: true }],
  [9, { strike: true }],
  [21, { underline: "double" }],
  [22, { bold: undefined, faint: undefined }],
  [23, { italic: undefined }],
  [24, { underline: undefined }],
  [25, { blink: undefined }],
  [27, { inverse: undefined }],
  [28, { hidden: undefined }],
  [29, { strike: undefined }],
  [39, { foreground: undefined }],
  [49, { background: undefined }],
]);

/** In a fixed order and without absent properties, so equal styles match. */
function merge(style: Style, change: Change): Style {
  const all = { ...style, ...change };
  const merged: Record<string, unknown> = {};
  for (const key of [
    "bold",
    "faint",
    "italic",
    "underline",
    "blink",
    "inverse",
    "hidden",
    "strike",
    "foreground",
    "background",
  ] as const)
    if (all[key] !== undefined) merged[key] = all[key];
  return merged;
}

export const sameStyle = (one: Style, other: Style) =>
  one === other || JSON.stringify(one) === JSON.stringify(other);

/** A number from 0 to 255, or undefined. An empty string is 0. */
function byte(text: string | undefined): number | undefined {
  if (text === undefined || !/^\d{0,9}$/.test(text)) return undefined;
  const value = Number(text);
  return value <= 255 ? value : undefined;
}

/** Read what follows 38 or 48, such as `5;208` or `2;255;135;0`. */
function extendedColor(operands: readonly string[]): Color | undefined {
  const [mode, ...rest] = operands.map(byte);
  if (rest.includes(undefined)) return undefined;
  if (mode === 5 && rest.length === 1) return rest[0];
  if (mode === 2 && rest.length === 3)
    return `#${rest.map((it) => (it ?? 0).toString(16).padStart(2, "0")).join("")}`;
  return undefined;
}

/**
 * Apply a whole escape sequence to a style. `understood` is false if it is not
 * SGR, the sequence that sets colors and styles, or if part of it is unknown.
 * The parts that are known still apply.
 */
export function applySequence(
  style: Style,
  sequence: string,
): { readonly style: Style; readonly understood: boolean } {
  // eslint-disable-next-line no-control-regex
  const parameters = /^\u001b\[([\d;:]*)m$/.exec(sequence)?.[1];
  if (parameters === undefined) return { style, understood: false };
  const codes = parameters.split(";");
  let next = style;
  let understood = true;
  for (let index = 0; index < codes.length; index++) {
    const [first = "", ...colons] = (codes[index] ?? "").split(":");
    const code = byte(first);
    if (code === 38 || code === 48 || code === 58) {
      let operands: string[] = colons;
      if (colons.length === 0) {
        // Take the operands with it even if they are wrong, so that they are
        // not mistaken for codes. An unknown mode takes everything.
        const mode = byte(codes[index + 1]);
        const count = mode === 2 ? 4 : mode === 5 ? 2 : codes.length;
        operands = codes.slice(index + 1, index + 1 + count);
        index += operands.length;
      } else if (colons[0] === "2" && colons.length === 5) {
        // 38:2::R:G:B has a color space, which is empty or 0.
        if (byte(colons[1]) === 0) operands = ["2", ...colons.slice(2)];
      }
      const color = extendedColor(operands);
      // 58 is the color of an underline, which Style does not have.
      if (color === undefined || code === 58) understood = false;
      else
        next = merge(
          next,
          code === 38 ? { foreground: color } : { background: color },
        );
      continue;
    }
    if (colons.length > 0) {
      const kind = byte(colons[0]);
      if (code === 4 && colons.length === 1 && kind !== undefined && kind < 6)
        next = merge(next, { underline: underlines[kind] });
      else understood = false;
      continue;
    }
    const change = code === undefined ? undefined : changes.get(code);
    if (code === undefined) understood = false;
    else if (code === 0) next = plain;
    else if (change !== undefined) next = merge(next, change);
    else if (code >= 30 && code <= 37)
      next = merge(next, { foreground: code - 30 });
    else if (code >= 40 && code <= 47)
      next = merge(next, { background: code - 40 });
    else if (code >= 90 && code <= 97)
      next = merge(next, { foreground: code - 90 + 8 });
    else if (code >= 100 && code <= 107)
      next = merge(next, { background: code - 100 + 8 });
    else understood = false;
  }
  return { style: next, understood };
}
