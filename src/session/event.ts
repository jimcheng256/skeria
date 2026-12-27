import type { Side } from "../telnet/options/option.ts";
import type { GmcpMessage, OptionReport } from "../telnet/options/reports.ts";
import type { CloseCause, WriteOutcome } from "../transport/upstream.ts";
import type { LineEnding } from "./lines.ts";
import type { StyledText } from "./styled-text.ts";

export const recordVersion = 1;

export interface ClientOrigin {
  readonly number: number;
  readonly name?: string;
}

export type ClientLifecycle = {
  readonly kind: "client";
  readonly state: "identified" | "left";
  readonly client: ClientOrigin & { readonly name: string };
};

export interface MessageContent {
  readonly to: number | "broadcast";
  readonly topic: string;
  readonly text: string;
  readonly replyTo?: number;
}

export type ClientMessage = MessageContent & {
  readonly kind: "message";
  readonly client: ClientOrigin;
};

export type JsonValue =
  null | boolean | number | string | readonly JsonValue[] | JsonObject;

export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export type AnnotationContent = {
  readonly target: number;
  readonly topic: string;
  readonly data: JsonValue;
};

export type Annotation = AnnotationContent & {
  readonly kind: "annotation";
  readonly client: ClientOrigin;
};

/** How a call ended. Only a provider's own replies are "done" or "failed". */
export type CallOutcome =
  "done" | "failed" | "cancelled" | "timed-out" | "provider-left";

/** One client called a command that another offers, or such a call ended. */
export type CallEvent =
  | {
      readonly kind: "call";
      readonly client: ClientOrigin;
      readonly to: ClientOrigin;
      readonly command: string;
      readonly arguments: JsonObject;
    }
  | {
      readonly kind: "call-ended";
      /** Who ended it. Absent if it took too long. */
      readonly client?: ClientOrigin;
      /** The number of the `call` event. */
      readonly call: number;
      readonly outcome: CallOutcome;
      readonly text?: string;
      readonly data?: JsonValue;
    };

/** What a client says about something that it does over time. */
export interface ActivityStatus {
  readonly title: string;
  /**
   * It waits for the game or for something that the player has to do, is paused
   * until the player lets it go on, or has a problem.
   */
  readonly state: "running" | "waiting" | "paused" | "attention";
  readonly progress?: {
    readonly done: number;
    readonly total?: number;
    readonly unit?: string;
  };
  /** The most important first. */
  readonly fields?: readonly {
    readonly label: string;
    readonly value: string;
  }[];
  /** What happens now. */
  readonly text?: string;
}

/** How an activity ended. Only the last one is not from its owner. */
export type ActivityOutcome = "done" | "failed" | "stopped" | "client-left";

/** The number of an activity is that of the event that started it. */
export type ActivityEvent = { readonly client: ClientOrigin } & (
  | {
      readonly kind: "activity";
      /** What sort of thing it is, such as "route". */
      readonly type: string;
      /** The event that led directly to it, as the client says. */
      readonly causedBy?: number;
      readonly status: ActivityStatus;
    }
  | {
      readonly kind: "activity-updated";
      readonly activity: number;
      /** All of it, and not only what is new. */
      readonly status: ActivityStatus;
    }
  /** A client asked the owner to stop, which has yet to do so. */
  | {
      readonly kind: "activity-stop";
      readonly activity: number;
      readonly reason?: string;
    }
  | {
      readonly kind: "activity-ended";
      readonly activity: number;
      /** The last one, so that this event can be read alone. */
      readonly title: string;
      readonly outcome: ActivityOutcome;
      /** The event that led directly to the end, as the owner says. */
      readonly causedBy?: number;
      readonly summary?: string;
      readonly reason?: string;
      /** For programs. Its meaning is up to the owner. */
      readonly data?: JsonValue;
    }
);

/** What happened, and which client caused it if known. */
export type EventBody = { readonly client?: ClientOrigin } & (
  | ClientLifecycle
  | ClientMessage
  | Annotation
  | CallEvent
  | ActivityEvent
  /** A connection opened. */
  | {
      readonly kind: "connection";
      readonly state: "open";
      readonly host: string;
      readonly port: number;
    }
  /** A connection or attempt ended. A failed attempt has no `open` before it. */
  | {
      readonly kind: "connection";
      readonly state: "closed";
      readonly host: string;
      readonly port: number;
      readonly cause: CloseCause;
    }
  /** One whole line of server output, or a prompt. It never changes. */
  | ({ readonly kind: "line"; readonly ending: LineEnding } & StyledText)
  | {
      readonly kind: "option";
      readonly side: Side;
      readonly option: number;
      readonly enabled: boolean;
    }
  /** What an option that is on found out. */
  | Exclude<OptionReport, { kind: "gmcp" | "window" }>
  /**
   * The server was told this size of window. `lent` is true if the client in
   * control lent it, and false if it is the session's preset.
   */
  | ({ readonly lent: boolean } & Extract<OptionReport, { kind: "window" }>)
  /**
   * A GMCP message. One that a client sent says where it came from, and one sent
   * while the server had ECHO on leaves out its data.
   */
  | ({ readonly kind: "gmcp"; readonly omitted?: "echo" } & GmcpMessage &
      InputSource)
  /** A command was queued for the server, which may not have received it. */
  | ({ readonly kind: "input"; readonly text: string } & InputSource)
  /** The same, sent while the server had ECHO on, so the text is left out. */
  | ({ readonly kind: "input"; readonly omitted: "echo" } & InputSource)
  /** The input or GMCP message with this number was not fully written. */
  | {
      readonly kind: "input-failed";
      readonly input: number;
      readonly outcome: Exclude<WriteOutcome, "written">;
    }
  /**
   * A client gained control, perhaps from another, or gave it up. The end of a
   * connection also ends control, without an event of its own.
   */
  | {
      readonly kind: "control";
      readonly state: "acquired";
      readonly grant: number;
      readonly takeover: boolean;
    }
  | {
      readonly kind: "control";
      readonly state: "released";
      readonly reason?: "lease-expired";
      readonly grant: number;
    }
  /** The kernel dropped or could not interpret something. */
  | { readonly kind: "diagnostic"; readonly message: string }
);

/** Where a command came from. */
export interface InputSource {
  readonly grant?: number;
  /** The client's own name for its request, to recognize it by later. */
  readonly request?: string;
  /** The event that led the client to send it, if it said so. */
  readonly causedBy?: number;
}

/** Every event keeps its `session` and `seq` for good. Together they name it. */
export interface EventHeader {
  readonly v: typeof recordVersion;
  /** Unique to one run of the kernel. */
  readonly session: string;
  /** Contiguous from 1 within the session. This alone decides order. */
  readonly seq: number;
  /**
   * UTC wall-clock time, which can jump or run backwards. For a line it is when
   * the first byte arrived, so a line can be older than the events before it.
   */
  readonly time: string;
  /** Which connection this concerns, counting from 1. */
  readonly generation: number;
}

export type SessionEvent = EventHeader & EventBody;

/**
 * The unfinished line at the end of the server's output. It is not an event and
 * has no sequence number. Each tail replaces the last, and a `line` event for
 * the same generation ends it.
 */
export interface Tail extends StyledText {
  readonly session: string;
  readonly generation: number;
  /** Higher for every tail in the session, so it names this exact one. */
  readonly revision: number;
  /** When its first byte arrived. The finished line will have the same time. */
  readonly time: string;
}
