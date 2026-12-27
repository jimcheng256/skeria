import type { LossReason } from "../session/control.ts";
import type {
  ActivityOutcome,
  ActivityStatus,
  AnnotationContent,
  CallOutcome,
  ClientOrigin,
  JsonObject,
  JsonValue,
  MessageContent,
  SessionEvent,
  Tail,
} from "../session/event.ts";
import type { RecordingHealth } from "../storage/recorder.ts";
import type { Gap, HistoryItem, StoredSession } from "../storage/store.ts";
import { Utf8Filter } from "../telnet/utf8.ts";
import type { UpstreamState, WriteOutcome } from "../transport/upstream.ts";
import {
  isActivityType,
  maximumEndDataBytes,
  parseStatus,
  type RunningActivity,
} from "./activities.ts";
import {
  isArguments,
  isCallText,
  isShortLine,
  isTyped,
  jsonBytes,
  maximumCallBytes,
  maximumTimeoutMilliseconds,
  maximumCompletionItems,
  parseItems,
  parseOffer,
  type CompletionItem,
  type OfferedCommand,
} from "./commands.ts";

/*
 * What clients and the kernel say to each other: one JSON object per line.
 * docs/client-protocol.md describes it for people who write clients.
 */

export const serviceVersion = 1;

/** The longest request, in bytes and without its newline. */
export const maximumRequestBytes = 132 * 1024;

export const directedEphemeral = {
  maximumDataBytes: 128 * 1024,
  maximumPendingBytes: 4 * 1024 * 1024,
  maximumTotalPendingBytes: 16 * 1024 * 1024,
} as const;

const maximumIdLength = 128;

/** The largest size of window that a game can be told, in each direction. */
export const largestWindow = 65_535;

/** The smallest size a client can lend. A smaller one is raised to this. */
export const lentFloor = { columns: 40, rows: 10 } as const;

export const eventKinds = [
  "connection",
  "line",
  "option",
  "charset",
  "gmcp",
  "input",
  "input-failed",
  "control",
  "window",
  "diagnostic",
  "client",
  "message",
  "annotation",
  "call",
  "call-ended",
  "activity",
  "activity-updated",
  "activity-stop",
  "activity-ended",
] as const satisfies readonly SessionEvent["kind"][];

export type EventKind = (typeof eventKinds)[number];

export type DraftMode = "watch" | "edit";

export const maximumDraftBytes = 4094;
/** A valid draft may be empty but has no line breaks or control characters. */
export function isDraftText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]*$/u.test(value) &&
    new TextEncoder().encode(value).length <= maximumDraftBytes
  );
}

export interface DraftContent {
  readonly revision: number;
  readonly text: string | null;
  readonly appliedSuggestion?: string;
}

export type DraftSnapshot = DraftContent & {
  readonly type: "input-draft";
  readonly client: ClientOrigin;
};

export interface SuggestionContent {
  readonly text: string;
  readonly baseRevision?: number;
}

export type InputSuggestion = SuggestionContent & {
  readonly type: "input-suggestion";
  readonly suggestion: string;
  readonly client: ClientOrigin;
};

export interface EventFilter {
  readonly kinds?: ReadonlySet<EventKind>;
  readonly topics?: readonly string[];
}

export interface TopicHints {
  readonly message?: readonly string[];
  readonly annotation?: readonly string[];
}

export type Request = { readonly id: string } & (
  | { readonly op: "status" }
  | { readonly op: "identify"; readonly name: string }
  | { readonly op: "sessions" }
  | (EventFilter & {
      readonly op: "subscribe";
      readonly ephemeral?: true;
      readonly session?: string;
      readonly inputDrafts?: DraftMode;
      /** Also be told what commands the clients offer. */
      readonly commands?: true;
      /** Also be told which activities are running. */
      readonly activities?: true;
      readonly after?: number;
      /** Begin this many events back, counting only the kinds asked for. */
      readonly last?: number;
    })
  | { readonly op: "unsubscribe" }
  | { readonly op: "get-event"; readonly seq: number }
  | (EventFilter & {
      readonly op: "history";
      readonly before: number;
      readonly limit: number;
    })
  | { readonly op: "advertise-topics"; readonly topics: TopicHints }
  | {
      readonly op: "offer-commands";
      readonly commands: readonly OfferedCommand[];
    }
  | {
      readonly op: "call";
      readonly to: number;
      readonly command: string;
      readonly arguments: JsonObject;
      readonly timeoutMs?: number;
    }
  | {
      readonly op: "reply";
      readonly call: number;
      readonly outcome: "done" | "failed";
      readonly text: string;
      readonly data?: JsonValue;
    }
  | { readonly op: "progress"; readonly call: number; readonly text: string }
  | { readonly op: "cancel"; readonly call: number }
  | {
      readonly op: "complete";
      readonly to: number;
      readonly command: string;
      readonly parameter: string;
      readonly text: string;
    }
  | {
      readonly op: "offer-completions";
      readonly completion: number;
      readonly items: readonly CompletionItem[];
    }
  | {
      readonly op: "start-activity";
      readonly type: string;
      readonly causedBy?: number;
      readonly status: ActivityStatus;
    }
  | {
      readonly op: "update-activity";
      readonly activity: number;
      readonly status: ActivityStatus;
    }
  | {
      readonly op: "end-activity";
      readonly activity: number;
      readonly outcome: Exclude<ActivityOutcome, "client-left">;
      readonly causedBy?: number;
      readonly summary?: string;
      readonly reason?: string;
      readonly data?: JsonValue;
    }
  | {
      readonly op: "stop-activity";
      readonly activity: number;
      readonly reason?: string;
    }
  | {
      readonly op: "acquire";
      readonly takeover: boolean;
      readonly expectedGrant?: number;
      readonly lease?: true;
    }
  | { readonly op: "renew"; readonly grant: number; readonly nonce: number }
  | { readonly op: "release"; readonly grant: number }
  | {
      readonly op: "send";
      readonly grant: number;
      readonly text: string;
      readonly causedBy?: number;
    }
  | {
      readonly op: "message";
      readonly ephemeral: true;
      readonly to: number | "broadcast";
      readonly topic: string;
      readonly data: JsonValue;
    }
  | ({ readonly op: "message" } & MessageContent)
  | ({ readonly op: "annotate" } & AnnotationContent)
  | ({ readonly op: "input-draft" } & DraftContent)
  | ({ readonly op: "suggest-input"; readonly to: number } & SuggestionContent)
  | {
      readonly op: "gmcp";
      readonly grant: number;
      readonly package: string;
      readonly data?: string;
    }
  | {
      readonly op: "commit";
      readonly generation: number;
      readonly revision: number;
    }
  | { readonly op: "disconnect"; readonly generation: number }
  /** Lend the size of this client's window, or withdraw it without one. */
  | {
      readonly op: "resize";
      readonly columns: number;
      readonly rows: number;
    }
  | { readonly op: "resize"; readonly columns?: undefined }
);

export type ErrorCode =
  | "bad-request"
  | "unsupported-version"
  | "unknown-session"
  | "not-ready"
  | "unknown-client"
  | "unknown-target"
  /** That client does not offer such a command. */
  | "unknown-command"
  /** It is not open, or belongs to another client. */
  | "unknown-call"
  /** It came too late, or belongs to another client. */
  | "unknown-completion"
  | "too-many-calls"
  /** It is not running, or belongs to another client. */
  | "unknown-activity"
  | "too-many-activities"
  | "too-many-updates"
  | "input-hidden"
  | "not-an-editor"
  | "stale-draft"
  | "bad-position"
  | "already-subscribed"
  | "not-subscribed"
  | "history-busy"
  | "too-many-clients"
  | "storage-failed"
  /** The expected grant no longer holds, even if control is vacant. */
  | "grant-changed"
  /** Another client has control. */
  | "control-held"
  /** The grant is not, or no longer, this client's. */
  | "not-in-control"
  | "not-connected"
  /** The server is not reading, and too much waits for it already. */
  | "backlog"
  /** The server has not turned on GMCP. */
  | "gmcp-off"
  /** The unfinished line is no longer the one named. */
  | "stale-tail";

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
  /** Whether a client has control. */
  readonly controlled: boolean;
  /** Whether input is hidden now, as it is for passwords. */
  readonly serverEchoes: boolean;
  /**
   * The size that the server is told, or will be if it asks, and how it is
   * decided: the preset, and whether the client in control may lend its own.
   */
  readonly window: {
    readonly columns: number;
    readonly rows: number;
    readonly follow: boolean;
    readonly presetColumns: number;
    readonly presetRows: number;
  };
  /** The newest event, or 0. */
  readonly latest: number;
  /** Events up to here are in storage. */
  readonly written: number;
  readonly recording: RecordingHealth;
  readonly clients: number;
  readonly connected: readonly (ClientOrigin & {
    readonly controlling: boolean;
    readonly inputDrafts?: DraftMode;
    readonly topics?: TopicHints;
    /** The names of the commands that it offers. */
    readonly commands?: readonly string[];
  })[];
}

export type Message =
  | {
      readonly type: "hello";
      readonly capabilities?: {
        readonly maximumRequestBytes: number;
        readonly directedEphemeral?: typeof directedEphemeral;
        readonly ephemeralBroadcast?: true;
        readonly expectedGrant?: true;
        readonly controlLease?: true;
      };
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
  | {
      readonly type: "identified";
      readonly id: string;
      readonly client: number;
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
      readonly type: "topics-advertised";
      readonly id: string;
      readonly client?: number;
    }
  | {
      readonly type: "event-result";
      readonly id: string;
      readonly item: HistoryItem;
    }
  | {
      readonly type: "history";
      readonly id: string;
      readonly session: string;
      readonly before: number;
      readonly nextBefore: number;
      readonly items: readonly HistoryItem[];
    }
  | {
      readonly type: "acquired";
      readonly lease?: true;
      readonly id: string;
      readonly grant: number;
      readonly generation: number;
      /** The number of the client that has control now. */
      readonly client: number;
    }
  | {
      readonly type: "challenge";
      readonly grant: number;
      readonly nonce: number;
    }
  | { readonly type: "renewed"; readonly id: string; readonly grant: number }
  | { readonly type: "released"; readonly id: string }
  /** Control was lost. It answers no request, so it has no ID. */
  | {
      readonly type: "revoked";
      readonly grant: number;
      readonly reason: LossReason;
      readonly by?: ClientOrigin;
      /** The `control` event of the loss, if there is one. */
      readonly seq?: number;
    }
  /** The command is recorded and queued. `settled` follows. */
  | { readonly type: "accepted"; readonly id: string; readonly seq: number }
  | {
      readonly type: "settled";
      readonly id: string;
      readonly seq: number;
      readonly outcome: WriteOutcome;
    }
  | { readonly type: "annotated"; readonly id: string; readonly seq: number }
  | {
      readonly type: "draft-shared";
      readonly id: string;
      readonly revision: number;
    }
  | {
      readonly type: "suggestion-forwarded";
      readonly id: string;
      readonly suggestion: string;
    }
  | DraftSnapshot
  | InputSuggestion
  | {
      readonly type: "commands-offered";
      readonly id: string;
      readonly client?: number;
    }
  /** All that is offered now. It replaces the last such message. */
  | {
      readonly type: "commands";
      readonly clients: readonly {
        readonly client: ClientOrigin;
        readonly commands: readonly OfferedCommand[];
      }[];
    }
  | { readonly type: "called"; readonly id: string; readonly call: number }
  /** For a provider: another client has called one of its commands. */
  | {
      readonly type: "call";
      readonly callerGrant?: number;
      readonly call: number;
      readonly client: ClientOrigin;
      readonly command: string;
      readonly arguments: JsonObject;
    }
  /** For a provider: nobody waits for this call any more. */
  | {
      readonly type: "call-stopped";
      readonly call: number;
      readonly reason: "cancelled" | "timed-out";
    }
  /** A reply, some progress or a cancellation was taken. */
  | {
      readonly type: "call-updated";
      readonly id: string;
      readonly call: number;
    }
  /** For a provider: how could this argument go on? */
  | {
      readonly type: "complete";
      readonly completion: number;
      readonly command: string;
      readonly parameter: string;
      readonly text: string;
    }
  | { readonly type: "completions-offered"; readonly id: string }
  | {
      readonly type: "completions";
      readonly id: string;
      readonly items: readonly CompletionItem[];
    }
  | {
      readonly type: "activity-started" | "activity-updated";
      readonly id: string;
      readonly activity: number;
    }
  /** For the owner: a client asks it to stop. */
  | {
      readonly type: "activity-stop";
      /** The event of the request. */
      readonly seq: number;
      readonly activity: number;
      readonly client: ClientOrigin;
      readonly reason?: string;
    }
  /** All that are running after the events that came before this. */
  | {
      readonly type: "activities";
      readonly activities: readonly RunningActivity[];
    }
  | {
      readonly type: "call-progress";
      readonly call: number;
      readonly text: string;
    }
  | {
      readonly type: "call-ended";
      readonly call: number;
      readonly outcome: CallOutcome;
      readonly text?: string;
      readonly data?: JsonValue;
    }
  | {
      readonly type: "queued";
      readonly id: string;
      readonly accepted?: number;
      readonly skipped?: number;
    }
  | {
      readonly type: "ephemeral";
      readonly client: ClientOrigin;
      readonly to: number | "broadcast";
      readonly topic: string;
      readonly data: JsonValue;
    }
  | { readonly type: "posted"; readonly id: string; readonly seq: number }
  | { readonly type: "committed"; readonly id: string; readonly seq: number }
  | { readonly type: "disconnecting"; readonly id: string }
  /** `applied` is true if the size is in effect, or will be after a moment. */
  | { readonly type: "resized"; readonly id: string; readonly applied: boolean }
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
  /** The session has ended, and the kernel is stopping. */
  | {
      readonly type: "bye";
      /** How many of the last events could not be saved, if any. */
      readonly unsaved?: number;
    };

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
  if (
    "ephemeral" in object &&
    (object["ephemeral"] !== true || (op !== "subscribe" && op !== "message"))
  )
    throw new RequestError(
      "bad-request",
      "ephemeral must be true on subscribe or message",
      id,
    );
  switch (op) {
    case "status":
    case "sessions":
    case "unsubscribe":
      return { op, id };
    case "identify": {
      const { name } = object;
      if (typeof name !== "string" || !/^[^\p{Cc}\p{Cs}]{1,64}$/u.test(name))
        throw new RequestError(
          "bad-request",
          '"name" must have 1 to 64 Unicode code points and no control characters',
          id,
        );
      return { op, id, name };
    }
    case "acquire": {
      const { takeover = false } = object;
      if (typeof takeover !== "boolean")
        throw new RequestError(
          "bad-request",
          `"takeover" must be true or false`,
          id,
        );
      if (
        "lease" in object &&
        (object["lease"] !== true || !("expectedGrant" in object))
      )
        throw new RequestError(
          "bad-request",
          "lease requires true and expectedGrant",
          id,
        );
      if ("expectedGrant" in object) {
        if (!takeover)
          throw new RequestError(
            "bad-request",
            "expectedGrant requires takeover true",
            id,
          );
        return {
          op,
          id,
          takeover,
          expectedGrant: positiveIn(object, "expectedGrant", id),
          ...(object["lease"] === true && { lease: true as const }),
        };
      }
      return { op, id, takeover };
    }
    case "renew":
      return {
        op,
        id,
        grant: positiveIn(object, "grant", id),
        nonce: positiveIn(object, "nonce", id),
      };
    case "release":
      return { op, id, grant: countIn(object, "grant", id) };
    case "send": {
      const { text } = object;
      if (typeof text !== "string")
        throw new RequestError("bad-request", `"text" must be a string`, id);
      return {
        op,
        id,
        grant: countIn(object, "grant", id),
        text,
        ...(object["causedBy"] !== undefined && {
          causedBy: positiveIn(object, "causedBy", id),
        }),
      };
    }
    case "message": {
      const { to, text, replyTo } = object;
      const recipient = to === "broadcast" ? to : positiveIn(object, "to", id);
      const topic = topicIn(object, id);
      if (object["ephemeral"] === true) {
        const data = object["data"];
        if (
          text !== undefined ||
          replyTo !== undefined ||
          (jsonBytes(data) ?? Infinity) > directedEphemeral.maximumDataBytes
        )
          throw new RequestError(
            "bad-request",
            `ephemeral requires up to ${directedEphemeral.maximumDataBytes} bytes of JSON data without text or replyTo`,
            id,
          );
        return {
          op,
          id,
          ephemeral: true,
          to: recipient,
          topic,
          data: data as JsonValue,
        };
      }
      if ("data" in object)
        throw new RequestError(
          "bad-request",
          "message data requires ephemeral delivery",
          id,
        );
      if (
        typeof text !== "string" ||
        !/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,4096}$/u.test(text)
      )
        throw new RequestError(
          "bad-request",
          '"text" must have 1 to 4096 single-line Unicode code points without controls',
          id,
        );
      return {
        op,
        id,
        to: recipient,
        topic,
        text,
        ...(replyTo !== undefined && {
          replyTo: positiveIn(object, "replyTo", id),
        }),
      };
    }
    case "annotate": {
      const { data } = object;
      if ((jsonBytes(data) ?? Infinity) > 8192)
        throw new RequestError(
          "bad-request",
          '"data" must be a JSON value of at most 8192 UTF-8 bytes',
          id,
        );
      return {
        op,
        id,
        target: positiveIn(object, "target", id),
        topic: topicIn(object, id),
        data: data as JsonValue,
      };
    }
    case "offer-commands": {
      const commands = parseOffer(object["commands"]);
      if (typeof commands === "string")
        throw new RequestError("bad-request", commands, id);
      return { op, id, commands };
    }
    case "call": {
      const { command, arguments: values = {}, timeoutMs } = object;
      if (typeof command !== "string")
        throw new RequestError("bad-request", '"command" must be a string', id);
      if (!isArguments(values))
        throw new RequestError(
          "bad-request",
          `"arguments" must be a JSON object of at most ${maximumCallBytes} UTF-8 bytes`,
          id,
        );
      if (
        timeoutMs !== undefined &&
        positiveIn(object, "timeoutMs", id) > maximumTimeoutMilliseconds
      )
        throw new RequestError(
          "bad-request",
          `"timeoutMs" must be at most ${maximumTimeoutMilliseconds}`,
          id,
        );
      return {
        op,
        id,
        to: positiveIn(object, "to", id),
        command,
        arguments: values,
        ...(timeoutMs !== undefined && { timeoutMs: timeoutMs as number }),
      };
    }
    case "reply": {
      const { outcome, text, data } = object;
      if (outcome !== "done" && outcome !== "failed")
        throw new RequestError(
          "bad-request",
          '"outcome" must be "done" or "failed"',
          id,
        );
      if (
        !isCallText(text) ||
        (data !== undefined && jsonBytes(data) === undefined) ||
        (jsonBytes({ text, data }) ?? Infinity) > maximumCallBytes
      )
        throw new RequestError(
          "bad-request",
          `"text" must be a string without controls other than line breaks, and with "data" have at most ${maximumCallBytes} UTF-8 bytes`,
          id,
        );
      return {
        op,
        id,
        call: positiveIn(object, "call", id),
        outcome,
        text,
        ...(data !== undefined && { data: data as JsonValue }),
      };
    }
    case "progress": {
      const { text } = object;
      if (!isCallText(text))
        throw new RequestError(
          "bad-request",
          `"text" must be a string without controls other than line breaks, of at most ${maximumCallBytes} UTF-8 bytes`,
          id,
        );
      return { op, id, call: positiveIn(object, "call", id), text };
    }
    case "cancel":
      return { op, id, call: positiveIn(object, "call", id) };
    case "complete": {
      const { command, parameter, text } = object;
      if (
        typeof command !== "string" ||
        typeof parameter !== "string" ||
        !isTyped(text)
      )
        throw new RequestError(
          "bad-request",
          '"command" and "parameter" must be strings, and "text" one line of up to 200 characters',
          id,
        );
      const to = positiveIn(object, "to", id);
      return { op, id, to, command, parameter, text };
    }
    case "offer-completions": {
      const items = parseItems(object["items"]);
      if (items === undefined)
        throw new RequestError(
          "bad-request",
          `"items" must be a list of up to ${maximumCompletionItems}, with a "value" and optional "description" of one line and up to 200 characters`,
          id,
        );
      const completion = positiveIn(object, "completion", id);
      return { op, id, completion, items };
    }
    case "start-activity": {
      const { type, causedBy } = object;
      if (!isActivityType(type))
        throw new RequestError(
          "bad-request",
          '"type" must be a lowercase word of up to 32 letters, digits and hyphens',
          id,
        );
      return {
        op,
        id,
        type,
        ...(causedBy !== undefined && {
          causedBy: positiveIn(object, "causedBy", id),
        }),
        status: statusIn(object, id),
      };
    }
    case "update-activity": {
      const activity = positiveIn(object, "activity", id);
      return { op, id, activity, status: statusIn(object, id) };
    }
    case "end-activity": {
      const { outcome, causedBy, data } = object;
      if (outcome !== "done" && outcome !== "failed" && outcome !== "stopped")
        throw new RequestError(
          "bad-request",
          '"outcome" must be "done", "failed" or "stopped"',
          id,
        );
      if (
        data !== undefined &&
        (jsonBytes(data) ?? Infinity) > maximumEndDataBytes
      )
        throw new RequestError(
          "bad-request",
          `"data" must be a JSON value of at most ${maximumEndDataBytes} UTF-8 bytes`,
          id,
        );
      return {
        op,
        id,
        activity: positiveIn(object, "activity", id),
        outcome,
        ...(causedBy !== undefined && {
          causedBy: positiveIn(object, "causedBy", id),
        }),
        ...shortLineIn(object, "summary", id),
        ...shortLineIn(object, "reason", id),
        ...(data !== undefined && { data: data as JsonValue }),
      };
    }
    case "stop-activity": {
      const activity = positiveIn(object, "activity", id);
      return { op, id, activity, ...shortLineIn(object, "reason", id) };
    }
    case "input-draft": {
      const { text, appliedSuggestion } = object;
      if (text !== null && !isDraftText(text))
        throw new RequestError(
          "bad-request",
          '"text" must be null or bounded single-line text',
          id,
        );
      if (
        appliedSuggestion !== undefined &&
        (text === null ||
          typeof appliedSuggestion !== "string" ||
          !/^s[1-9]\d{0,15}$/.test(appliedSuggestion))
      )
        throw new RequestError(
          "bad-request",
          '"appliedSuggestion" must name a suggestion on a visible snapshot',
          id,
        );
      return {
        op,
        id,
        text,
        revision: positiveIn(object, "revision", id),
        ...(appliedSuggestion !== undefined && { appliedSuggestion }),
      };
    }
    case "suggest-input": {
      const { text, baseRevision } = object;
      if (!isDraftText(text))
        throw new RequestError(
          "bad-request",
          '"text" must be bounded single-line text',
          id,
        );
      return {
        op,
        id,
        text,
        to: positiveIn(object, "to", id),
        ...(baseRevision !== undefined && {
          baseRevision: positiveIn(object, "baseRevision", id),
        }),
      };
    }
    case "gmcp": {
      const { package: name, data } = object;
      if (typeof name !== "string")
        throw new RequestError("bad-request", `"package" must be a string`, id);
      if (data !== undefined && typeof data !== "string")
        throw new RequestError(
          "bad-request",
          `"data" must be a string, such as JSON text`,
          id,
        );
      const grant = countIn(object, "grant", id);
      return {
        op,
        id,
        grant,
        package: name,
        ...(data !== undefined && { data }),
      };
    }
    case "commit":
      return {
        op,
        id,
        generation: countIn(object, "generation", id),
        revision: countIn(object, "revision", id),
      };
    case "disconnect":
      return { op, id, generation: countIn(object, "generation", id) };
    case "resize":
      return { op, id, ...parseSize(object, id) };
    case "subscribe":
      return parseSubscribe(object, id);
    case "advertise-topics":
      return { op, id, topics: parseTopicHints(object["topics"], id) };
    case "get-event":
      return { op, id, seq: positiveIn(object, "seq", id) };
    case "history": {
      const { before } = object;
      if (typeof before !== "number" || !Number.isSafeInteger(before))
        throw new RequestError(
          "bad-request",
          '"before" must be a safe integer',
          id,
        );
      const limit =
        object["limit"] === undefined ? 200 : countIn(object, "limit", id);
      if (limit < 1 || limit > 500)
        throw new RequestError(
          "bad-request",
          '"limit" must be between 1 and 500',
          id,
        );
      return { op, id, before, limit, ...parseFilter(object, id) };
    }
    default:
      throw new RequestError("bad-request", `unknown "op"`, id);
  }
}

/** Read a field that must be a whole number, 0 or more. */
function countIn(
  object: Record<string, unknown>,
  name: string,
  id: string,
): number {
  const value = object[name];
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new RequestError(
      "bad-request",
      `"${name}" must be a whole number, 0 or more`,
      id,
    );
  return value as number;
}

function isTopic(topic: unknown): topic is string {
  return (
    typeof topic === "string" &&
    /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,64}$/u.test(topic)
  );
}

function topicIn(object: Record<string, unknown>, id: string): string {
  const { topic } = object;
  if (!isTopic(topic))
    throw new RequestError(
      "bad-request",
      '"topic" must have 1 to 64 single-line Unicode code points without controls',
      id,
    );
  return topic;
}

function statusIn(object: Record<string, unknown>, id: string): ActivityStatus {
  const status = parseStatus(object["status"]);
  if (typeof status === "string")
    throw new RequestError("bad-request", status, id);
  return status;
}

/** An optional line, as an object to spread. */
function shortLineIn<Name extends string>(
  object: Record<string, unknown>,
  name: Name,
  id: string,
): { readonly [name in Name]?: string } {
  const value = object[name];
  if (value === undefined) return {};
  if (!isShortLine(value))
    throw new RequestError(
      "bad-request",
      `"${name}" must be one line of up to 200 characters`,
      id,
    );
  return { [name]: value } as { readonly [name in Name]: string };
}

function positiveIn(
  object: Record<string, unknown>,
  name: string,
  id: string,
): number {
  const value = object[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new RequestError(
      "bad-request",
      `"${name}" must be a positive safe integer`,
      id,
    );
  return value;
}

/** Both a number of columns and of rows, or neither. */
function parseSize(object: Record<string, unknown>, id: string) {
  const { columns, rows } = object;
  if (columns === undefined && rows === undefined) return {};
  const isSize = (value: unknown) =>
    Number.isSafeInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= largestWindow;
  if (!isSize(columns) || !isSize(rows))
    throw new RequestError(
      "bad-request",
      `"columns" and "rows" must both be whole numbers from 1 to ${largestWindow}, or both be absent`,
      id,
    );
  return { columns: columns as number, rows: rows as number };
}

function parseKinds(object: Record<string, unknown>, id: string) {
  const { kinds } = object;
  if (kinds === undefined) return {};
  if (!(Array.isArray(kinds) && kinds.length > 0 && kinds.every(isKind)))
    throw new RequestError(
      "bad-request",
      `"kinds" must list some of ${eventKinds.join(", ")}`,
      id,
    );
  return { kinds: new Set(kinds) };
}

const maximumTopicPrefixes = 32;

function topicList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= maximumTopicPrefixes &&
    value.every(isTopic)
  );
}

function parseFilter(object: Record<string, unknown>, id: string): EventFilter {
  const { topics } = object;
  if (topics !== undefined && (!topicList(topics) || topics.length === 0))
    throw new RequestError(
      "bad-request",
      '"topics" must list 1 to 32 valid topic prefixes',
      id,
    );
  return { ...parseKinds(object, id), ...(topics !== undefined && { topics }) };
}

function parseTopicHints(value: unknown, id: string): TopicHints {
  const refuse = () =>
    new RequestError(
      "bad-request",
      '"topics" must be an object with up to 32 topic prefixes under "message" and "annotation"',
      id,
    );
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw refuse();
  const hints = value as Record<string, unknown>;
  if (
    Object.keys(hints).some((key) => key !== "message" && key !== "annotation")
  )
    throw refuse();
  const { message = [], annotation = [] } = hints;
  if (
    !topicList(message) ||
    !topicList(annotation) ||
    message.length + annotation.length > maximumTopicPrefixes
  )
    throw refuse();
  return {
    ...(message.length > 0 && { message }),
    ...(annotation.length > 0 && { annotation }),
  };
}

function parseSubscribe(object: Record<string, unknown>, id: string): Request {
  const { session, inputDrafts, commands, activities } = object;
  const after =
    object["after"] === undefined ? undefined : countIn(object, "after", id);
  const last =
    object["last"] === undefined ? undefined : countIn(object, "last", id);
  const refuse = (message: string) =>
    new RequestError("bad-request", message, id);
  if (session !== undefined && typeof session !== "string")
    throw refuse(`"session" must be a string`);
  if (
    inputDrafts !== undefined &&
    inputDrafts !== "watch" &&
    inputDrafts !== "edit"
  )
    throw refuse('"inputDrafts" must be "watch" or "edit"');
  if (commands !== undefined && typeof commands !== "boolean")
    throw refuse('"commands" must be true or false');
  if (activities !== undefined && typeof activities !== "boolean")
    throw refuse('"activities" must be true or false');
  if (after !== undefined && last !== undefined)
    throw refuse(`use "after" or "last", not both`);
  return {
    op: "subscribe",
    ...(object["ephemeral"] === true && { ephemeral: true }),
    id,
    ...(session !== undefined && { session }),
    ...(inputDrafts !== undefined && { inputDrafts }),
    ...(commands === true && { commands }),
    ...(activities === true && { activities }),
    ...(after !== undefined && { after }),
    ...(last !== undefined && { last }),
    ...parseFilter(object, id),
  };
}
