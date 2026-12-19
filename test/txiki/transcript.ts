import {
  TelnetProtocol,
  type ProtocolObserver,
} from "../../src/telnet/protocol.ts";

/** Collects protocol events in comparable form, merging adjacent text. */
export class Transcript implements ProtocolObserver {
  readonly protocol = new TelnetProtocol(this);
  readonly events: [kind: string, value?: string][] = [];
  readonly diagnostics: string[] = [];
  readonly replies: number[] = [];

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
