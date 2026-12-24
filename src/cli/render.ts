import { eventKinds, type Message } from "../service/messages.ts";
import type { ClientOrigin, SessionEvent } from "../session/event.ts";
import { plain, type Color, type Style } from "../session/style.ts";
import type { StyledText } from "../session/styled-text.ts";
import { closeReason } from "../transport/upstream.ts";

/**
 * What a person reads. A game can send GMCP messages with every line, and they
 * would crowd out the lines when only the last few events are wanted.
 */
export const readableKinds = eventKinds.filter(
  (kind) =>
    kind !== "gmcp" &&
    kind !== "window" &&
    kind !== "client" &&
    kind !== "annotation" &&
    kind !== "call" &&
    kind !== "call-ended" &&
    kind !== "activity" &&
    kind !== "activity-updated" &&
    kind !== "activity-stop",
);

/** One line of what an activity came to, or none if it says nothing. */
function describeEnd({
  title,
  outcome,
  summary,
  reason,
}: Extract<SessionEvent, { kind: "activity-ended" }>): string | undefined {
  const what = {
    done: summary,
    failed: summary === undefined ? "failed" : `failed: ${summary}`,
    stopped: summary ?? (reason === undefined ? undefined : "stopped"),
    "client-left": "ended, because its client has left",
  }[outcome];
  const said = [what, reason].filter((part) => part !== undefined);
  return said.length === 0 ? undefined : `-- ${title}: ${said.join(": ")}`;
}

export function takeoverNotice(by: ClientOrigin | undefined): string {
  const name =
    by?.name ?? (by === undefined ? "another client" : `client ${by.number}`);
  return `${name} took control`;
}

export interface RenderOptions {
  /** Show unfinished lines as they grow, which needs a terminal. */
  readonly unfinished: boolean;
  readonly color: boolean;
  /**
   * Draw every underline as a single one. Pi TUI does not understand the codes
   * of the others, and loses a style with one where it wraps a line.
   */
  readonly plainUnderlines?: boolean;
}

const underlineCodes = {
  single: "4",
  double: "21",
  curly: "4:3",
  dotted: "4:4",
  dashed: "4:5",
};

function colorCode(color: Color, base: 38 | 48): string {
  if (typeof color === "number") return `${base};5;${color}`;
  const channels = [1, 3, 5].map((at) =>
    Number.parseInt(color.slice(at, at + 2), 16),
  );
  return `${base};2;${channels.join(";")}`;
}

function styleCodes(style: Style, plainUnderlines: boolean): string {
  const codes = ["0"];
  if (style.bold) codes.push("1");
  if (style.faint) codes.push("2");
  if (style.italic) codes.push("3");
  if (style.underline)
    codes.push(underlineCodes[plainUnderlines ? "single" : style.underline]);
  if (style.blink) codes.push("5");
  if (style.inverse) codes.push("7");
  if (style.hidden) codes.push("8");
  if (style.strike) codes.push("9");
  if (style.foreground !== undefined)
    codes.push(colorCode(style.foreground, 38));
  if (style.background !== undefined)
    codes.push(colorCode(style.background, 48));
  return codes.join(";");
}

/** Remove what could disturb the terminal. Tabs are harmless. */
const printable = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g, "");

function describe(event: Exclude<SessionEvent, { kind: "line" }>) {
  switch (event.kind) {
    case "connection":
      return event.state === "open"
        ? `-- connected to ${event.host}:${event.port}`
        : `-- disconnected from ${event.host}:${event.port}: ${closeReason(event.cause)}`;
    case "input":
      return "text" in event ? `> ${event.text}` : "> (hidden)";
    case "input-failed":
      return event.outcome === "discarded"
        ? "-- that command was not sent"
        : "-- that command may not have been sent";
    case "message": {
      const { number, name } = event.client;
      const sender =
        name === undefined ? `client ${number}` : `${name} (#${number})`;
      return `-- ${sender} [${event.topic}]: ${event.text}`;
    }
    case "diagnostic":
      return `-- ${event.message}`;
    case "activity-ended":
      return describeEnd(event);
    case "control":
    case "option":
    case "charset":
    case "gmcp":
    case "window":
    case "annotation":
    case "call":
    case "call-ended":
    case "activity":
    case "activity-updated":
    case "activity-stop":
    case "client":
      return undefined;
  }
}

/** What to add when the end of a session was lost, as on a full disk. */
export const describeUnsaved = (unsaved = 0): string =>
  unsaved === 0
    ? ""
    : `, but its last ${unsaved === 1 ? "event" : `${unsaved} events`} could not be saved`;

/** Text with its styles as escape sequences, from a position on. */
export function styled(
  { text, spans = [] }: StyledText,
  {
    color,
    plainUnderlines = false,
  }: Pick<RenderOptions, "color" | "plainUnderlines">,
  from = 0,
): string {
  if (!color) return printable(text.slice(from));
  let output = "";
  let at = from;
  const add = (end: number, style: Style) => {
    const part = printable(text.slice(at, Math.max(at, end)));
    at = Math.max(at, end);
    if (part === "") return;
    output +=
      style === plain
        ? part
        : `\u001b[${styleCodes(style, plainUnderlines)}m${part}\u001b[0m`;
  };
  for (const { start, end, style } of spans) {
    add(start, plain);
    add(end, style);
  }
  add(text.length, plain);
  return output;
}

/** Turns what the kernel sends into text for people. */
export class Renderer {
  readonly #options: RenderOptions;
  /** The part of an unfinished line that is already on the screen. */
  #shown = "";
  /** Whether the cursor is partway along a line. */
  #isMidLine = false;
  #wasDegraded = false;

  constructor(options: RenderOptions) {
    this.#options = options;
  }

  /** The player pressed Enter, which moved the cursor to a new line. */
  entered(): void {
    this.#isMidLine = false;
  }

  render(message: Message): string {
    switch (message.type) {
      case "event":
        return message.event.kind === "line"
          ? this.#line(message.event)
          : this.notice(describe(message.event));
      case "tail":
        return this.#options.unfinished ? this.#extend(message.tail) : "";
      case "gap":
        return this.notice(
          `-- events ${message.from} to ${message.to} are missing (${message.reason})`,
        );
      case "recording":
        return this.#recording(message.recording);
      case "bye":
        return this.notice(
          `-- the session has ended${describeUnsaved(message.unsaved)}`,
        );
      default:
        return "";
    }
  }

  #line(content: StyledText): string {
    const wasEntered = this.#shown !== "" && !this.#isMidLine;
    const rest = this.#extend(content);
    this.#shown = "";
    this.#isMidLine = false;
    // The player's Enter has already ended a prompt that is now complete.
    return wasEntered && rest === "" ? "" : `${rest}\n`;
  }

  /** Show the part of the line that is not on the screen yet. */
  #extend(content: StyledText): string {
    const continues = content.text.startsWith(this.#shown);
    const output = continues
      ? styled(content, this.#options, this.#shown.length)
      : `${this.#isMidLine ? "\n" : ""}${styled(content, this.#options)}`;
    this.#shown = content.text;
    if (output !== "") this.#isMidLine = true;
    return output;
  }

  /** A message of our own, on a line of its own. */
  notice(text: string | undefined): string {
    if (text === undefined) return "";
    const separate = this.#isMidLine ? "\n" : "";
    this.#shown = "";
    this.#isMidLine = false;
    return `${separate}${printable(text)}\n`;
  }

  #recording({
    state,
    reason = "",
    lost,
  }: Extract<Message, { type: "recording" }>["recording"]): string {
    const wasDegraded = this.#wasDegraded;
    this.#wasDegraded = state === "degraded";
    if (state === "degraded")
      return this.notice(`-- history is not being saved: ${reason}`);
    return wasDegraded
      ? this.notice(`-- history is being saved again; ${lost} events lost`)
      : "";
  }
}
