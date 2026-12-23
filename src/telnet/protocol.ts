import { defaultDescription, type ClientDescription } from "./description.ts";
import { EscapeFilter } from "./escapes.ts";
import { NewlineFilter } from "./newlines.ts";
import { Negotiation } from "./negotiation.ts";
import { ECHO } from "./options/echo.ts";
import { END_OF_RECORD } from "./options/end-of-record.ts";
import { GMCP } from "./options/gmcp.ts";
import { supportedOptions } from "./options/index.ts";
import { NAWS, windowSizePayload } from "./options/window-size.ts";
import type { Side } from "./options/option.ts";
import type { OptionReport } from "./options/reports.ts";
import {
  encodeSubnegotiation,
  EOR,
  GA,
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
  /** An option that is on found something out. */
  report(report: OptionReport): void;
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
  readonly #options: Negotiation;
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
  /** The size to tell the server, and the last one it was told. */
  #window: { columns: number; rows: number };
  #hasNegotiated = false;
  #toldWindow = "";

  constructor(
    observer: ProtocolObserver,
    description: ClientDescription = defaultDescription,
  ) {
    this.#observer = observer;
    this.#window = { columns: description.columns, rows: description.rows };
    this.#options = new Negotiation(supportedOptions, description, {
      reply: (bytes) => {
        observer.reply(bytes);
      },
      option: (side, option, enabled) => {
        this.#flush();
        observer.option(side, option, enabled);
        if (side === "local" && option === NAWS && enabled) {
          // Each time the option is turned on, the size is told again.
          this.#toldWindow = "";
          this.#tellWindow();
        }
      },
      report: (report) => {
        this.#flush();
        observer.report(report);
      },
      diagnostic: (message) => {
        this.malformed(message);
      },
    });
  }

  /** True while the server says it handles echo, as it does for passwords. */
  get serverEchoes(): boolean {
    return this.#options.isEnabled("remote", ECHO);
  }

  get speaksGmcp(): boolean {
    return this.#options.isEnabled("remote", GMCP);
  }

  /** Whether the server has shown that it understands Telnet. */
  get hasNegotiated(): boolean {
    return this.#hasNegotiated;
  }

  /**
   * Whether part of a character or escape sequence has arrived but cannot be
   * published yet.
   */
  get isHolding(): boolean {
    return this.#utf8.isHolding || this.#escapes.isHolding;
  }

  /**
   * Change the size of the window, and tell the server if it has asked and does
   * not know it yet. Each is from 0 to 65535.
   */
  resize(columns: number, rows: number): void {
    this.#window = { columns, rows };
    if (this.#options.isEnabled("local", NAWS)) this.#tellWindow();
  }

  #tellWindow(): void {
    const { columns, rows } = this.#window;
    const told = `${columns}x${rows}`;
    if (told === this.#toldWindow) return;
    this.#toldWindow = told;
    this.#observer.reply(
      encodeSubnegotiation(NAWS, windowSizePayload(columns, rows)),
    );
    this.#observer.report({ kind: "window", columns, rows });
  }

  /** The connection is open, so announce what Skeria supports. */
  start(): void {
    this.#options.start();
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
    this.#hasNegotiated = true;
    this.#options.receive(verb, option);
  }

  subnegotiation(option: number, payload: Uint8Array): void {
    this.#options.subnegotiation(option, payload);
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
