/** How many characters of a session ID are shown. */
const shortLength = 8;

/**
 * The end of a session ID. The beginning would not do, because it is the time,
 * and sessions started within about a minute of each other share it.
 */
export const shortId = (id: string): string => id.slice(-shortLength);

/**
 * The IDs that this text can stand for: a whole ID, or at least as much of its
 * end as is shown.
 */
export function matchingIds(text: string, ids: readonly string[]): string[] {
  const wanted = text.toLowerCase();
  if (wanted.length < shortLength) return [];
  return ids.filter((id) => id.endsWith(wanted));
}
