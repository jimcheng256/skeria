import {
  TelnetProtocol,
  type ProtocolObserver,
} from "../../src/telnet/protocol.ts";
import type { ClientDescription } from "../../src/telnet/description.ts";
import type { OptionReport } from "../../src/telnet/options/reports.ts";

/** Collects protocol events in comparable form, merging adjacent text. */
export class Transcript implements ProtocolObserver {
  readonly protocol: TelnetProtocol;
  readonly events: string[][] = [];
  readonly diagnostics: string[] = [];
  readonly replies: number[] = [];

  constructor(description?: ClientDescription) {
    this.protocol = new TelnetProtocol(this, description);
  }

  text(text: string): void {
    const last = this.events.at(-1);
    if (last?.[0] === "text") last[1] = `${last[1] ?? ""}${text}`;
    else this.events.push(["text", text]);
  }

  /** Put back where it was. Only the line assembler keeps them apart. */
  control(sequence: string): void {
    this.text(sequence);
  }

  prompt(signal: string): void {
    this.events.push(["prompt", signal]);
  }

  option(side: string, option: number, enabled: boolean): void {
    this.events.push(["option", `${side} ${option} ${enabled ? "on" : "off"}`]);
  }

  report(report: OptionReport): void {
    if (report.kind === "charset")
      this.events.push(["charset", report.charset]);
    else if (report.kind === "window")
      this.events.push(["window", `${report.columns}x${report.rows}`]);
    else {
      const { direction, data } = report;
      this.events.push([
        "gmcp",
        direction,
        report.package,
        ...(data === undefined ? [] : [data]),
      ]);
    }
  }

  reply(bytes: Uint8Array): void {
    this.replies.push(...bytes);
  }

  diagnostic(message: string): void {
    this.diagnostics.push(message);
  }

  /** Note a command the way the specification expects it to be recorded. */
  input(line: string): void {
    this.events.push(this.protocol.serverEchoes ? ["input"] : ["input", line]);
  }
}

export const hex = (text: string) =>
  Uint8Array.from(text.split(" "), (byte) => Number.parseInt(byte, 16));

/** Bytes written as numbers and text. */
export const wire = (...parts: (number | string)[]): number[] =>
  parts.flatMap((part) =>
    typeof part === "number" ? part : [...new TextEncoder().encode(part)],
  );

/** Every way to cut the bytes in two, plus one byte at a time. */
export function* divisions(bytes: Uint8Array): Generator<Uint8Array[]> {
  for (let at = 0; at <= bytes.length; at++)
    yield [bytes.subarray(0, at), bytes.subarray(at)];
  yield Array.from(bytes, (byte) => new Uint8Array([byte]));
}

export function parse(
  pieces: Iterable<Uint8Array>,
  description?: ClientDescription,
) {
  const transcript = new Transcript(description);
  for (const piece of pieces) transcript.protocol.receive(piece);
  transcript.protocol.end();
  const { events, diagnostics, replies } = transcript;
  return { events, diagnostics, replies };
}
