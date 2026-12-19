import type { SessionEvent } from "../session/event.ts";

/*
 * The seam between history and how it is kept. Nothing here depends on a
 * format, so another one can replace text files. Events arrive already
 * numbered, and a format must return them with the same identity.
 */

export interface SessionInfo {
  readonly id: string;
  /** A friendly name, which need not be unique. */
  readonly name: string;
  /** UTC wall-clock time. */
  readonly started: string;
}

/** A session found in storage. Its details may be damaged or missing. */
export type StoredSession = Pick<SessionInfo, "id"> & Partial<SessionInfo>;

export type GapReason =
  /** Recording failed for so long that memory no longer had these events. */
  | "not-recorded"
  /** They should be in storage but cannot be read. */
  | "damaged"
  /** The last record was cut short, as a crash can do. */
  | "truncated";

/** Events that cannot be returned. Both ends are included. */
export interface Gap {
  readonly type: "gap";
  readonly from: number;
  readonly to: number;
  readonly reason: GapReason;
}

export type HistoryItem =
  { readonly type: "event"; readonly event: SessionEvent } | Gap;

export interface HistoryWriter {
  /**
   * Add items that follow directly from those already added. If this rejects,
   * none of them count as added, and the caller may try again with items that
   * start at the same place.
   */
  append(items: readonly HistoryItem[]): Promise<void>;
  close(): Promise<void>;
}

/** The sole right to a stored session that nobody is recording. */
export interface SessionClaim {
  /**
   * Delete the session and give up the claim. If this rejects, the session is
   * either untouched or no longer listed, never listed with a part missing.
   */
  remove(): Promise<void>;
  /** Give up the claim and leave the session as it was. */
  release(): void;
}

export interface HistoryStore {
  /**
   * Begin a new session. Failures appear on the first append. Nobody can claim
   * the session from then until the writer is closed or its process ends.
   */
  create(session: SessionInfo): HistoryWriter;
  /** Every stored session, oldest first. */
  sessions(): Promise<StoredSession[]>;
  has(session: string): Promise<boolean>;
  /** How many bytes the session takes in storage. */
  size(session: string): Promise<number>;
  /** Fails if the session is being recorded, or claimed by someone else. */
  claim(session: string): Promise<SessionClaim | "unknown" | "in-use">;
  /**
   * Read the events numbered above `after` in order, up to `through` if given.
   * Whatever cannot be returned appears as a gap.
   */
  read(
    session: string,
    after: number,
    through?: number,
  ): AsyncGenerator<HistoryItem>;
}
