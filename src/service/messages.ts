import type { SessionEvent, Tail } from "../session/event.ts";
import type { RecordingHealth } from "../storage/recorder.ts";
import type { Gap, StoredSession } from "../storage/store.ts";
import { Utf8Filter } from "../telnet/utf8.ts";
import type { UpstreamState } from "../transport/upstream.ts";

/*
 * What clients and the kernel say to each other: one JSON object per line.
 * docs/client-protocol.md describes it for people who write clients.
 */

export const serviceVersion = 1;

/** The longest request, in bytes and without its newline. */
export const maximumRequestBytes = 64 * 1024;

const maximumIdLength = 128;

const eventKinds = [
  "connection",
  "line",
  "option",
  "input",
  "input-failed",
  "diagnostic",
] as const satisfies readonly SessionEvent["kind"][];

export type EventKind = (typeof eventKinds)[number];

export type Request = { readonly id: string } & (
  | { readonly op: "status" }
  | { readonly op: "sessions" }
  | {
      readonly op: "subscribe";
      readonly session?: string;
      readonly after?: number;
      readonly kinds?: ReadonlySet<EventKind>;
    }
  | { readonly op: "unsubscribe" }
);

export type ErrorCode =
  | "bad-request"
  | "unsupported-version"
  | "unknown-session"
  | "bad-position"
  | "already-subscribed"
  | "not-subscribed"
  | "too-many-clients"
  | "storage-failed";

export interface Status {
  readonly session: string;
  readonly name: string;
  readonly started: string;
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly connection: UpstreamState;
  /** Counts connections from 1. */
  readonly generation: number;
  /** The newest event, or 0. */
  readonly latest: number;
  /** Events up to here are in storage. */
  readonly written: number;
  readonly recording: RecordingHealth;
  readonly clients: number;
}

export type Message =
  | {
      readonly type: "hello";
      readonly session: string;
      readonly name: string;
      readonly latest: number;
    }
  | {
      readonly type: "error";
      /** Absent if the request was too damaged to tell. */
      readonly id?: string;
      readonly code: ErrorCode;
      readonly message: string;
    }
  | { readonly type: "status"; readonly id: string; readonly status: Status }
  | {
      readonly type: "sessions";
      readonly id: string;
      readonly sessions: readonly StoredSession[];
    }
  | {
      readonly type: "subscribed";
      readonly id: string;
      readonly session: string;
      /** Events up to here, if any, are replayed. */
      readonly through: number | null;
    }
  | { readonly type: "unsubscribed"; readonly id: string }
  | {
      readonly type: "event";
      readonly replay: boolean;
      readonly event: SessionEvent;
    }
  | Gap
  /** The replay is complete. Everything after this is live. */
  | { readonly type: "live" }
  | { readonly type: "tail"; readonly tail: Tail }
  | { readonly type: "recording"; readonly recording: RecordingHealth }
  /** An earlier session has been replayed to its end. */
  | { readonly type: "end" }
  /** The kernel is stopping. */
  | { readonly type: "bye" };

export const encodeMessage = (message: Message): string =>
  `${JSON.stringify({ v: serviceVersion, ...message })}\n`;

export class RequestError extends Error {
  override name = "RequestError";
  readonly code: ErrorCode;
  readonly id: string | undefined;

  constructor(code: ErrorCode, message: string, id?: string) {
    super(message);
    this.code = code;
    this.id = id;
  }
}

const isKind = (value: unknown): value is EventKind =>
  eventKinds.some((kind) => kind === value);

/** Read one JSON object, or return undefined. */
export function parseObject(
  bytes: Uint8Array,
): Record<string, unknown> | undefined {
  const utf8 = new Utf8Filter();
  const text = utf8.push(bytes) + utf8.end();
  if (utf8.replaced > 0) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseRequest(bytes: Uint8Array): Request {
  const object = parseObject(bytes);
  if (object === undefined)
    throw new RequestError("bad-request", "not a JSON object in UTF-8");
  const { v, id, op } = object;
  if (typeof id !== "string" || id.length > maximumIdLength)
    throw new RequestError(
      "bad-request",
      `"id" must be a string of at most ${maximumIdLength} characters`,
    );
  if (v !== serviceVersion)
    throw new RequestError(
      "unsupported-version",
      `"v" must be ${serviceVersion}`,
      id,
    );
  switch (op) {
    case "status":
    case "sessions":
    case "unsubscribe":
      return { op, id };
    case "subscribe":
      return parseSubscribe(object, id);
    default:
      throw new RequestError("bad-request", `unknown "op"`, id);
  }
}

function parseSubscribe(object: Record<string, unknown>, id: string): Request {
  const { session, after, kinds } = object;
  const refuse = (message: string) =>
    new RequestError("bad-request", message, id);
  if (session !== undefined && typeof session !== "string")
    throw refuse(`"session" must be a string`);
  if (
    after !== undefined &&
    (!Number.isSafeInteger(after) || (after as number) < 0)
  )
    throw refuse(`"after" must be a whole number, 0 or more`);
  if (
    kinds !== undefined &&
    !(Array.isArray(kinds) && kinds.length > 0 && kinds.every(isKind))
  )
    throw refuse(`"kinds" must list some of ${eventKinds.join(", ")}`);
  return {
    op: "subscribe",
    id,
    ...(session !== undefined && { session }),
    ...(after !== undefined && { after: after as number }),
    ...(kinds !== undefined && { kinds: new Set(kinds) }),
  };
}
