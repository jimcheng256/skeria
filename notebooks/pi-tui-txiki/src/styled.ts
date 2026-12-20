/* Text with the styles that Skeria keeps beside it, for a terminal. */
export interface Style {
  readonly bold?: true;
  readonly faint?: true;
  readonly italic?: true;
  readonly blink?: true;
  readonly inverse?: true;
  readonly hidden?: true;
  readonly strike?: true;
  readonly underline?: unknown;
  readonly foreground?: number | string;
  readonly background?: number | string;
}
export interface Span {
  readonly start: number;
  readonly end: number;
  readonly style: Style;
}

const switches = [
  ["bold", 1],
  ["faint", 2],
  ["italic", 3],
  ["underline", 4],
  ["blink", 5],
  ["inverse", 7],
  ["hidden", 8],
  ["strike", 9],
] as const;

function color(value: number | string, base: 38 | 48): string | undefined {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > 255) return undefined;
    // The first 16 follow the terminal's own theme.
    if (value < 8) return `${base - 8 + value}`;
    if (value < 16) return `${base + 52 + value - 8}`;
    return `${base};5;${value}`;
  }
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value);
  if (hex === null) return undefined;
  const parts = hex.slice(1).map((part) => Number.parseInt(part, 16));
  return `${base};2;${parts.join(";")}`;
}

/** Nothing but our own sequences may reach the terminal. */
const clean = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replaceAll(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g, "");

export function styled(text: string, spans: readonly Span[] = []): string {
  let result = "";
  let at = 0;
  for (const { start, end, style } of spans) {
    if (start < at || end <= start) continue;
    const codes: string[] = switches
      .filter(([name]) => style[name] !== undefined)
      .map(([, code]) => `${code}`);
    for (const [value, base] of [
      [style.foreground, 38],
      [style.background, 48],
    ] as const) {
      const code = value === undefined ? undefined : color(value, base);
      if (code !== undefined) codes.push(code);
    }
    result += clean(text.slice(at, start));
    const part = clean(text.slice(start, end));
    result +=
      codes.length === 0 ? part : `\u001b[${codes.join(";")}m${part}\u001b[0m`;
    at = end;
  }
  return result + clean(text.slice(at));
}
