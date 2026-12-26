// The synthetic grid uses one ASCII glyph per cell. Bound both dimensions
// before allocating any rows. Even the largest grid fits the demo payload.
export interface Size {
  width: number;
  height: number;
}
export function validSize(value: unknown): value is Size {
  return (
    typeof value === "object" &&
    value !== null &&
    "width" in value &&
    "height" in value &&
    [value.width, value.height].every(
      (n) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 128,
    )
  );
}
export function grid({ width, height }: Size, revision: number) {
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) =>
      String((x + y + revision) % 10),
    ).join(""),
  );
}
export function validRows(value: unknown, size: Size): value is string[] {
  return (
    Array.isArray(value) &&
    value.length === size.height &&
    value.every(
      (row) =>
        typeof row === "string" &&
        row.length === size.width &&
        /^[0-9]+$/.test(row),
    )
  );
}
