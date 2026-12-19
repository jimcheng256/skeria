import { EscapeFilter } from "./escapes.ts";
import { NewlineFilter } from "./newlines.ts";
import { ECHO, END_OF_RECORD, OptionStates, type Side } from "./options.ts";
import {
  EOR,
  GA,
  IAC,
  Tokenizer,
  type TokenHandler,
  type Verb,
} from "./tokenizer.ts";
import { Utf8Filter } from "./utf8.ts";

export type PromptSignal = "ga" | "eor";

/** Calls arrive synchronously and in stream order. */
export interface ProtocolObserver {
  /**
   * Never empty, and without escape sequences. Where one call ends and the next
   * begins means nothing.
   */
  text(text: string): void;
  /** A whole escape sequence, or the start of one that was never completed. */
  control(sequence: string, isWhole: boolean): void;
  /** The server marked the preceding text as a prompt. */
  prompt(signal: PromptSignal): void;
  option(side: Side, option: number, enabled: boolean): void;
  /** Bytes to send now, ahead of anything written after this call. */
  reply(bytes: Uint8Array): void;
  /** Input was dropped or cut short. */
  diagnostic(message: string): void;
}

/**
 * The client end of one Telnet connection. Create a new one for each
 * connection, because no state carries over.
 *
 * Input passes through filters in a fixed order: Telnet controls, UTF-8, escape
 * sequences, then line endings. Each keeps its own state and holds back only what it cannot
 * settle yet, so none of them sees a unit that an earlier one left unfinished.
 */
export class TelnetProtocol implements TokenHandler {
  readonly #observer: ProtocolObserver;
  readonly #tokenizer = new Tokenizer(this);
  readonly #options = new OptionStates();
  readonly #utf8 = new Utf8Filter();
  readonly #escapes = new EscapeFilter({
    text: (text) => {
      this.#text += this.#newlines.push(text);
    },
    control: (sequence, isWhole) => {
      this.#text += this.#newlines.end();
      this.#flush();
      this.#observer.control(sequence, isWhole);
    },
  });
  readonly #newlines = new NewlineFilter();
  #text = "";

  constructor(observer: ProtocolObserver) {
    this.#observer = observer;
  }

  /** True while the server says it handles echo, as it does for passwords. */
  get serverEchoes(): boolean {
    return this.#options.isEnabled("remote", ECHO);
  }

  /**
   * Whether part of a character or escape sequence has arrived but cannot be
   * published yet.
   */
  get isHolding(): boolean {
    return this.#utf8.isHolding || this.#escapes.isHolding;
  }

  receive(bytes: Uint8Array): void {
    this.#tokenizer.push(bytes);
    this.#flush();
  }

  /** The server has finished. Report anything still held back. */
  end(): void {
    this.#escapes.push(this.#utf8.end());
    this.#escapes.end();
    this.#text += this.#newlines.end();
    this.#flush();
    this.#tokenizer.end();
  }

  data(bytes: Uint8Array): void {
    this.#escapes.push(this.#utf8.push(bytes));
  }

  command(code: number): void {
    if (code === GA) this.#prompt("ga");
    else if (code === EOR && this.#options.isEnabled("remote", END_OF_RECORD))
      this.#prompt("eor");
  }

  negotiation(verb: Verb, option: number): void {
    const { reply, change } = this.#options.receive(verb, option);
    if (reply !== undefined)
      this.#observer.reply(new Uint8Array([IAC, ...reply]));
    if (change === undefined) return;
    this.#flush();
    this.#observer.option(change.side, change.option, change.enabled);
  }

  /** No accepted option uses subnegotiation yet. */
  subnegotiation(option: number): void {
    this.malformed(`ignored subnegotiation for option ${option}`);
  }

  malformed(message: string): void {
    this.#flush();
    this.#observer.diagnostic(message);
  }

  #prompt(signal: PromptSignal): void {
    this.#flush();
    this.#observer.prompt(signal);
  }

  #flush(): void {
    const text = this.#text;
    if (text === "") return;
    this.#text = "";
    this.#observer.text(text);
  }
}

/** Encode one command for sending. The line must not contain a line break. */
export function encodeLine(line: string): Uint8Array {
  if (/[\r\n]/.test(line))
    throw new RangeError("a line cannot contain CR or LF");
  // UTF-8 never contains the byte 255, so there is no IAC to escape.
  return new TextEncoder().encode(`${line}\r\n`);
}
