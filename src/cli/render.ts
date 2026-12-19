import type { Message } from "../service/messages.ts";
import type { SessionEvent } from "../session/event.ts";
import { plain, type Color, type Style } from "../session/style.ts";
import type { StyledText } from "../session/styled-text.ts";
import type { CloseCause } from "../transport/upstream.ts";

export interface RenderOptions {
  /** Show unfinished lines as they grow, which needs a terminal. */
  readonly unfinished: boolean;
  readonly color: boolean;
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

function styleCodes(style: Style): string {
  const codes = ["0"];
  if (style.bold) codes.push("1");
  if (style.faint) codes.push("2");
  if (style.italic) codes.push("3");
  if (style.underline) codes.push(underlineCodes[style.underline]);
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

function closeReason(cause: CloseCause): string {
  switch (cause.kind) {
    case "requested":
    case "cancelled":
      return "as requested";
    case "remote":
      return "closed by the server";
    case "connect-failed":
      return `could not connect: ${cause.message}`;
    case "connect-timeout":
      return "could not connect in time";
    case "write-overflow":
      return "the server stopped reading";
    case "error":
      return cause.message;
  }
}

function notice(event: Exclude<SessionEvent, { kind: "line" }>) {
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
    case "diagnostic":
      return `-- ${event.message}`;
    case "option":
      return undefined;
  }
}

/** Turns what the kernel sends into text for people. */
export class Renderer {
  readonly #options: RenderOptions;
  /** The part of an unfinished line that is already on the screen. */
  #shown = "";
  #wasDegraded = false;

  constructor(options: RenderOptions) {
    this.#options = options;
  }

  render(message: Message): string {
    switch (message.type) {
      case "event":
        return message.event.kind === "line"
          ? this.#line(message.event)
          : this.#notice(notice(message.event));
      case "tail":
        return this.#options.unfinished ? this.#extend(message.tail) : "";
      case "gap":
        return this.#notice(
          `-- events ${message.from} to ${message.to} are missing (${message.reason})`,
        );
      case "recording":
        return this.#recording(message.recording);
      case "bye":
        return this.#notice("-- the kernel has stopped");
      default:
        return "";
    }
  }

  #line(content: StyledText): string {
    const output = `${this.#extend(content)}\n`;
    this.#shown = "";
    return output;
  }

  /** Show the part of the line that is not on the screen yet. */
  #extend(content: StyledText): string {
    const continues = content.text.startsWith(this.#shown);
    const output = continues
      ? this.#styled(content, this.#shown.length)
      : `\n${this.#styled(content, 0)}`;
    this.#shown = content.text;
    return output;
  }

  #styled({ text, spans = [] }: StyledText, from: number): string {
    if (!this.#options.color) return printable(text.slice(from));
    let output = "";
    let at = from;
    const add = (end: number, style: Style) => {
      const part = printable(text.slice(at, Math.max(at, end)));
      at = Math.max(at, end);
      if (part === "") return;
      output +=
        style === plain ? part : `\u001b[${styleCodes(style)}m${part}\u001b[0m`;
    };
    for (const { start, end, style } of spans) {
      add(start, plain);
      add(end, style);
    }
    add(text.length, plain);
    return output;
  }

  #notice(text: string | undefined): string {
    if (text === undefined) return "";
    const separate = this.#shown === "" ? "" : "\n";
    this.#shown = "";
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
      return this.#notice(`-- history is not being saved: ${reason}`);
    return wasDegraded
      ? this.#notice(`-- history is being saved again; ${lost} events lost`)
      : "";
  }
}
