import { readableKinds } from "../cli/render.ts";
import { messageOf } from "../runtime/errors.ts";
import type { Message } from "../service/messages.ts";
import type { Entry, VirtualList } from "./virtual-list.ts";

export const maximumScrollbackEvents = 10_000;
const pageLimit = 200;
const historyIdPrefix = "history-";
type HistoryReply = Extract<Message, { type: "history" }>;
type HistoryItem = HistoryReply["items"][number];

interface PendingPage {
  readonly id: string;
  readonly before: number;
  readonly limit: number;
}

interface BackfillOptions {
  readonly session: string;
  readonly list: Pick<VirtualList, "count" | "prepend">;
  readonly request: (page: PendingPage) => Promise<void>;
  readonly render: (item: HistoryItem) => Entry | undefined;
  readonly draw: () => void;
}

/** A single cursor for the older edge of the displayed session. */
export class HistoryBackfill {
  readonly #options: BackfillOptions;
  #before: number | undefined;
  #through: number | undefined;
  #live = false;
  #closed = false;
  #count = 0;
  #pending: PendingPage | undefined;
  #notice = "";

  constructor(options: BackfillOptions) {
    this.#options = options;
  }

  get notice(): string {
    return this.#notice;
  }

  observe(message: Message): void {
    if (this.#live) return;
    switch (message.type) {
      case "subscribed":
        this.#through = message.through ?? undefined;
        break;
      case "event":
        this.#before ??= message.event.seq;
        break;
      case "gap":
        this.#before ??= message.from;
        break;
      case "live":
        if (this.#through !== undefined) this.#before ??= this.#through + 1;
        this.#live = true;
        break;
    }
  }

  evicted(through: number): void {
    this.#before = Math.max(this.#before ?? 1, through + 1);
  }

  close(): void {
    this.#closed = true;
    this.#pending = undefined;
    this.#notice = "";
  }

  load(): void {
    if (this.#closed || this.#pending !== undefined) return;
    const before = this.#before;
    if (!this.#live || before === undefined) {
      this.#say("waiting for initial history");
    } else if (before <= 1) {
      this.#say("start of history");
    } else if (this.#space === 0) {
      this.#say("scrollback is full");
    } else {
      const page = {
        id: `${historyIdPrefix}${++this.#count}`,
        before,
        limit: Math.min(this.#space, pageLimit),
      };
      this.#pending = page;
      this.#say("loading older history");
      void this.#options.request(page).catch((error: unknown) => {
        if (this.#pending !== page) return;
        this.#pending = undefined;
        this.#say(messageOf(error));
      });
    }
  }

  /** Return true if this is a history reply or an error for its active request. */
  receive(message: Message): boolean {
    const page = this.#pending;
    if (
      message.type === "error" &&
      message.id?.startsWith(historyIdPrefix) === true
    ) {
      if (page !== undefined && message.id === page.id) {
        this.#pending = undefined;
        this.#say(message.message);
      }
      return true;
    }
    if (message.type !== "history") return false;
    if (page === undefined || message.id !== page.id) return true;
    this.#pending = undefined;
    let entries: Entry[];
    try {
      entries = this.#entries(message, page);
    } catch {
      this.#say("invalid history reply");
      return true;
    }
    const space = this.#space;
    if (space === 0) {
      this.#say("scrollback is full");
      return true;
    }
    const excess = Math.max(0, entries.length - space);
    const droppedThrough = entries[excess - 1]?.through;
    this.#options.list.prepend(entries.slice(excess));
    this.#before =
      droppedThrough === undefined ? message.nextBefore : droppedThrough + 1;
    this.#say(
      this.#before === 1
        ? "start of history"
        : this.#space === 0
          ? "scrollback is full"
          : "",
    );
    return true;
  }

  get #space(): number {
    return Math.max(0, maximumScrollbackEvents - this.#options.list.count);
  }

  #say(notice: string): void {
    this.#notice = notice;
    this.#options.draw();
  }

  #entries(reply: HistoryReply, page: PendingPage): Entry[] {
    const { nextBefore, items } = reply;
    if (
      reply.session !== this.#options.session ||
      reply.before !== page.before ||
      !Number.isSafeInteger(nextBefore) ||
      nextBefore < 1 ||
      nextBefore >= page.before ||
      !Array.isArray(items) ||
      items.length > page.limit
    )
      throw new Error("invalid page");

    const ordered: { item: HistoryItem; through: number }[] = [];
    let previous = nextBefore - 1;
    for (const item of items as readonly HistoryItem[]) {
      const [from, through] = bounds(item, this.#options.session);
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(through) ||
        from <= previous ||
        through < from ||
        through >= page.before
      )
        throw new Error("invalid positions");
      previous = through;
      ordered.push({ item, through });
    }
    const entries: Entry[] = [];
    for (const { item, through } of ordered) {
      const rendered = this.#options.render(item);
      if (rendered !== undefined) entries.push({ ...rendered, through });
    }
    return entries;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bounds(item: unknown, session: string): [number, number] {
  if (!isObject(item)) throw new Error("invalid item");
  if (item["type"] === "event") {
    const event = item["event"];
    if (
      !isObject(event) ||
      event["session"] !== session ||
      !readableKinds.some((kind) => kind === event["kind"]) ||
      typeof event["seq"] !== "number"
    )
      throw new Error("invalid event");
    validateText(event);
    return [event["seq"], event["seq"]];
  }
  const { type, from, to, reason } = item;
  if (
    type !== "gap" ||
    typeof from !== "number" ||
    typeof to !== "number" ||
    (reason !== "not-recorded" &&
      reason !== "damaged" &&
      reason !== "truncated")
  )
    throw new Error("invalid gap");
  return [from, to];
}

function validateText(event: Record<string, unknown>): void {
  const { kind, text, spans, message, omitted, state, host, port, cause } =
    event;
  switch (kind) {
    case "line": {
      if (typeof text !== "string") throw new Error("invalid line");
      if (spans === undefined) return;
      if (!Array.isArray(spans)) throw new Error("invalid spans");
      let previous = 0;
      for (const span of spans as readonly unknown[]) {
        if (!isObject(span)) throw new Error("invalid span");
        const { start, end, style } = span;
        if (
          typeof start !== "number" ||
          typeof end !== "number" ||
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < previous ||
          end <= start ||
          end > text.length ||
          !isObject(style)
        )
          throw new Error("invalid span");
        previous = end;
      }
      break;
    }
    case "input":
      if (typeof text !== "string" && omitted !== "echo")
        throw new Error("invalid input");
      break;
    case "diagnostic":
      if (typeof message !== "string") throw new Error("invalid diagnostic");
      break;
    case "connection":
      if (
        (state !== "open" && state !== "closed") ||
        typeof host !== "string" ||
        typeof port !== "number" ||
        (state === "closed" && !isObject(cause))
      )
        throw new Error("invalid connection");
      break;
  }
}
