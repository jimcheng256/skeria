// Offline only. Both encodings describe the same cells in row-major order.
export function grid(size: number, dense: boolean, compact: boolean) {
  const palette = [" ", "·", "山", "🌲", '"', "\\", "~", "#"];
  const rows = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const n = y * size + x;
      return !dense && n % 10 !== 0 ? 0 : 1 + (n % (palette.length - 1));
    }),
  );
  const meta = {
    revision: 7,
    width: size,
    height: size,
    label: '"North" \\ 山',
  };
  return compact
    ? { ...meta, palette, rows: rows.map((row) => row.join("")) }
    : {
        ...meta,
        cells: rows.flatMap((row, y) =>
          row.flatMap((index, x) =>
            index === 0 ? [] : [{ x, y, glyph: palette[index] }],
          ),
        ),
      };
}
export function sizes(data: object) {
  const bytes = (value: object) => Buffer.byteLength(JSON.stringify(value));
  const body = { to: 3, topic: "view.grid", data };
  return [
    bytes(data),
    bytes({ v: 1, id: "f1", op: "message", ephemeral: true, ...body }),
    bytes({ v: 1, type: "ephemeral", client: { number: 7 }, ...body }),
  ] as const;
}
