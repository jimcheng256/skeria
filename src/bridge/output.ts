import type { SessionEvent } from "../session/event.ts";
import type { StyledText } from "../session/styled-text.ts";
import type { TelnetPeer } from "./telnet-peer.ts";

type Line = Extract<SessionEvent, { kind: "line" }>;

/**
 * The line as the game sent it, without its ending, apart from invalid UTF-8.
 * A sequence that never ended is left out, because it could disturb the
 * client's terminal.
 */
export function originalOf({ text, controls = [] }: StyledText): string {
  let original = "";
  let from = 0;
  for (const { at, sequence, meaning } of controls) {
    original += text.slice(from, at);
    if (meaning !== "broken") original += sequence;
    from = at;
  }
  return original + text.slice(from);
}

/**
 * What a MUD client sees: the game's lines as they arrive, prompts marked as
 * the game would mark them, and notices of the bridge's own on lines of their
 * own.
 */
export class BridgeOutput {
  readonly #peer: Pick<TelnetPeer, "write" | "newline" | "prompt">;
  /** The part of an unfinished line that the client has already. */
  #shown = "";
  /** Whether the client's cursor is partway along a line. */
  #isMidLine = false;
  /** The client entered a line while an unfinished one was shown. */
  #wasEntered = false;

  constructor(peer: Pick<TelnetPeer, "write" | "newline" | "prompt">) {
    this.#peer = peer;
  }

  /** The unfinished line grew. */
  tail(content: StyledText): void {
    this.#extend(originalOf(content));
  }

  line(line: Line): void {
    const wasEntered = this.#wasEntered;
    const wrote = this.#extend(originalOf(line));
    this.#shown = "";
    this.#wasEntered = false;
    switch (line.ending) {
      case "newline":
      case "closed":
        // The client's own Enter has already ended a prompt that is now
        // complete.
        if (!wasEntered || wrote) this.#peer.newline();
        this.#isMidLine = false;
        return;
      case "ga":
      case "eor":
      case "committed":
        this.#peer.prompt();
        this.#isMidLine = true;
        return;
      case "limit":
        // The next line continues this one.
        this.#isMidLine = true;
        return;
    }
  }

  /** A message of the bridge's own, on a line of its own. */
  notice(text: string): void {
    if (this.#isMidLine) this.#peer.newline();
    this.#peer.write(text);
    this.#peer.newline();
    this.#shown = "";
    this.#isMidLine = false;
    this.#wasEntered = false;
  }

  /** The client entered a line, which moved its cursor to a new one. */
  entered(): void {
    if (this.#shown !== "") this.#wasEntered = true;
    this.#isMidLine = false;
  }

  /** Send what the client does not have yet. Returns whether it sent any. */
  #extend(original: string): boolean {
    let rest: string;
    if (original.startsWith(this.#shown))
      rest = original.slice(this.#shown.length);
    else {
      // The line is not what was shown of it, which should not happen.
      if (this.#isMidLine) this.#peer.newline();
      rest = original;
    }
    this.#shown = original;
    if (rest === "") return false;
    this.#peer.write(rest);
    this.#isMidLine = true;
    return true;
  }
}
