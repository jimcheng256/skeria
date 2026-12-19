import { recordVersion, type SessionEvent } from "../session/event.ts";
import { Utf8Filter } from "../telnet/utf8.ts";
import type { Files, OutputFile } from "./files.ts";
import type {
  GapReason,
  HistoryItem,
  HistoryStore,
  HistoryWriter,
  SessionInfo,
  StoredSession,
} from "./store.ts";

/*
 * History as text: one JSON object per line. Each session has a directory named
 * by its ID. It holds files named by the first sequence number in them. A file
 * starts with a header line. After that, each line is an event or a gap.
 */

const format = "skeria-history";
const formatVersion = 1;

/** A file this large is full, and the next append starts another. */
export const historyFileBytes = 1024 * 1024;

const LF = 10;
const sessionName = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const fileName = /^\d{12}\.jsonl$/;
const nameFor = (first: number) => `${String(first).padStart(12, "0")}.jsonl`;

type Line =
  | {
      readonly type: "header";
      readonly name?: string;
      readonly started?: string;
    }
  | { readonly type: "event"; readonly event: SessionEvent }
  | { readonly type: "gap"; readonly from: number; readonly to: number }
  | { readonly type: "damaged" };

const damaged: Line = { type: "damaged" };

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

function parseLine(bytes: Uint8Array, session: string): Line {
  const utf8 = new Utf8Filter();
  const text = utf8.push(bytes) + utf8.end();
  if (utf8.replaced > 0) return damaged;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return damaged;
  }
  if (typeof value !== "object" || value === null) return damaged;
  const record = value as Record<string, unknown>;
  if (record["session"] !== session) return damaged;
  if (record["format"] === format) {
    if (record["v"] !== formatVersion)
      throw new Error(`unsupported history version ${String(record["v"])}`);
    const { name, started } = record as Partial<SessionInfo>;
    return {
      type: "header",
      ...(typeof name === "string" && { name }),
      ...(typeof started === "string" && { started }),
    };
  }
  if (record["kind"] === "gap") {
    const { from, to } = record;
    return isCount(from) && isCount(to) && from <= to
      ? { type: "gap", from, to }
      : damaged;
  }
  if (record["v"] !== recordVersion || typeof record["kind"] !== "string")
    return damaged;
  return isCount(record["seq"])
    ? { type: "event", event: value as SessionEvent }
    : damaged;
}

/** Split a file into lines. `whole` is false for a last line with no newline. */
async function* readLines(
  files: Files,
  path: string,
): AsyncGenerator<{ bytes: Uint8Array; whole: boolean }> {
  let held: Uint8Array[] = [];
  const join = (last: Uint8Array) => {
    if (held.length === 0) return last;
    const parts = [...held, last];
    const line = new Uint8Array(parts.reduce((sum, it) => sum + it.length, 0));
    let at = 0;
    for (const part of parts) {
      line.set(part, at);
      at += part.length;
    }
    held = [];
    return line;
  };
  for await (const piece of files.read(path)) {
    let start = 0;
    for (;;) {
      const end = piece.indexOf(LF, start);
      if (end === -1) break;
      yield { bytes: join(piece.subarray(start, end)), whole: true };
      start = end + 1;
    }
    if (start < piece.length) held.push(piece.slice(start));
  }
  if (held.length > 0) yield { bytes: join(new Uint8Array()), whole: false };
}

class JsonlWriter implements HistoryWriter {
  readonly #files: Files;
  readonly #root: string;
  readonly #session: SessionInfo;
  readonly #fileBytes: number;
  #directoryMade = false;
  #file: OutputFile | undefined;
  /** How much of the file is known to be good. */
  #size = 0;
  /** A write failed, so there may be part of a record after the good part. */
  #needsRepair = false;

  constructor(
    files: Files,
    root: string,
    session: SessionInfo,
    fileBytes: number,
  ) {
    this.#files = files;
    this.#root = root;
    this.#session = session;
    this.#fileBytes = fileBytes;
  }

  async append(items: readonly HistoryItem[]): Promise<void> {
    const [first] = items;
    if (first === undefined) return;
    if (this.#file === undefined || this.#size >= this.#fileBytes)
      await this.#startFile(
        first.type === "gap" ? first.from : first.event.seq,
      );
    const file = this.#file as OutputFile;
    if (this.#needsRepair) {
      await file.truncate(this.#size);
      this.#needsRepair = false;
    }
    const bytes = new TextEncoder().encode(this.#encode(items));
    try {
      await file.write(bytes, this.#size);
    } catch (error) {
      this.#needsRepair = true;
      // Repair now if possible, so that a crash leaves a clean file.
      await file.truncate(this.#size).then(
        () => (this.#needsRepair = false),
        () => undefined,
      );
      throw error;
    }
    this.#size += bytes.length;
  }

  async close(): Promise<void> {
    await this.#file?.close();
    this.#file = undefined;
  }

  async #startFile(first: number): Promise<void> {
    const directory = `${this.#root}/${this.#session.id}`;
    if (!this.#directoryMade) {
      await this.#files.ensureDirectory(this.#root);
      // This fails if the ID was ever used before, which protects that history.
      await this.#files.createDirectory(directory);
      this.#directoryMade = true;
    }
    const next = await this.#files.createFile(`${directory}/${nameFor(first)}`);
    const previous = this.#file;
    this.#file = next;
    this.#size = 0;
    // Everything in it was written, so failing to close it loses nothing.
    await previous?.close().catch(() => undefined);
  }

  #encode(items: readonly HistoryItem[]): string {
    const session = this.#session.id;
    const lines = items.map((item) =>
      JSON.stringify(
        item.type === "event"
          ? item.event
          : { session, kind: "gap", from: item.from, to: item.to },
      ),
    );
    if (this.#size === 0) {
      const { name, started } = this.#session;
      lines.unshift(
        JSON.stringify({ format, v: formatVersion, session, name, started }),
      );
    }
    return `${lines.join("\n")}\n`;
  }
}

export class JsonlStore implements HistoryStore {
  readonly #files: Files;
  readonly #root: string;
  readonly #fileBytes: number;

  constructor(files: Files, root: string, fileBytes = historyFileBytes) {
    this.#files = files;
    this.#root = root;
    this.#fileBytes = fileBytes;
  }

  create(session: SessionInfo): HistoryWriter {
    if (!sessionName.test(session.id))
      throw new RangeError(`not a session ID: ${session.id}`);
    return new JsonlWriter(this.#files, this.#root, session, this.#fileBytes);
  }

  async sessions(): Promise<StoredSession[]> {
    const names = await this.#files.list(this.#root);
    const found: StoredSession[] = [];
    for (const id of names.filter((it) => sessionName.test(it)).sort())
      found.push({ id, ...(await this.#details(id)) });
    return found;
  }

  async #details(id: string): Promise<Partial<SessionInfo>> {
    const [first] = await this.#fileNames(id);
    if (first === undefined) return {};
    for await (const { bytes } of readLines(
      this.#files,
      `${this.#root}/${id}/${first}`,
    )) {
      const line = parseLine(bytes, id);
      if (line.type !== "header") break;
      const { name, started } = line;
      return {
        ...(name !== undefined && { name }),
        ...(started !== undefined && { started }),
      };
    }
    return {};
  }

  async #fileNames(session: string): Promise<string[]> {
    const names = await this.#files.list(`${this.#root}/${session}`);
    return names.filter((name) => fileName.test(name)).sort();
  }

  async *read(
    session: string,
    after: number,
    through = Number.POSITIVE_INFINITY,
  ): AsyncGenerator<HistoryItem> {
    if (!sessionName.test(session))
      throw new RangeError(`not a session ID: ${session}`);
    const names = await this.#fileNames(session);
    const firsts = names.map((name) => Number.parseInt(name, 10));
    // Start with the last file that can contain the position.
    const start = Math.max(
      0,
      firsts.findLastIndex((first) => first <= after + 1),
    );

    /** The number that the next record should have. */
    let next = start === 0 ? 1 : (firsts[start] as number);
    /** Unreadable lines since the last readable one. */
    let unreadable = 0;
    function* missing(to: number, reason: GapReason): Generator<HistoryItem> {
      const from = Math.max(next, after + 1);
      const last = Math.min(to, through);
      if (from <= last) yield { type: "gap", from, to: last, reason };
      next = Math.max(next, to + 1);
    }

    for (const [index, name] of names.entries()) {
      if (index < start) continue;
      const path = `${this.#root}/${session}/${name}`;
      for await (const { bytes, whole } of readLines(this.#files, path)) {
        if (next > through) return;
        if (!whole && index === names.length - 1) {
          if (unreadable > 0) yield* missing(next + unreadable - 1, "damaged");
          yield* missing(next, "truncated");
          unreadable = 0;
          break;
        }
        const line = whole ? parseLine(bytes, session) : damaged;
        if (line.type === "damaged") unreadable++;
        if (line.type !== "event" && line.type !== "gap") continue;
        const from = line.type === "gap" ? line.from : line.event.seq;
        // A repeat of something already read.
        if (from < next) continue;
        // The numbers show how much the unreadable lines held.
        yield* missing(from - 1, "damaged");
        unreadable = 0;
        if (line.type === "gap") yield* missing(line.to, "not-recorded");
        else {
          if (from > after && from <= through) yield line;
          next = from + 1;
        }
      }
    }
    if (unreadable > 0) yield* missing(next + unreadable - 1, "damaged");
    if (Number.isFinite(through)) yield* missing(through, "damaged");
  }
}
