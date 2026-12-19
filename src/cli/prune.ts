export interface PruneRule {
  /** Choose sessions that started longer ago than this, in milliseconds. */
  readonly olderThan?: number;
  /** Then choose the oldest, until the rest take at most this many bytes. */
  readonly keep?: number;
}

export interface PruneCandidate {
  readonly id: string;
  /** May be missing or unreadable. Then its age is unknown. */
  readonly started?: string;
  readonly bytes: number;
  /** It counts towards the total, but is never chosen. */
  readonly inUse: boolean;
}

/** Choose the sessions to delete. They must be given oldest first. */
export function chooseSessions<T extends PruneCandidate>(
  sessions: readonly T[],
  { olderThan, keep }: PruneRule,
  now: number,
): { readonly chosen: readonly T[]; readonly remaining: number } {
  let remaining = sessions.reduce((sum, { bytes }) => sum + bytes, 0);
  const chosen = new Set<T>();
  const choose = (isWanted: (session: T) => boolean) => {
    for (const session of sessions) {
      if (session.inUse || chosen.has(session) || !isWanted(session)) continue;
      chosen.add(session);
      remaining -= session.bytes;
    }
  };
  // An unreadable time is not a number, and no comparison with that is true.
  if (olderThan !== undefined)
    choose(({ started = "" }) => now - Date.parse(started) > olderThan);
  if (keep !== undefined) choose(() => remaining > keep);
  return { chosen: sessions.filter((it) => chosen.has(it)), remaining };
}
