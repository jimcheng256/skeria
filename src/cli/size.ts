const units = ["B", "KB", "MB", "GB", "TB"] as const;

/** A size to read at a glance, such as "142 KB". A KB is 1000 bytes, as in Finder. */
export function describeSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  // Compare as rounded, so that nothing is shown as "1000 KB" or "10.0 KB".
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit > 0 && value < 9.95 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[unit] ?? ""}`;
}
