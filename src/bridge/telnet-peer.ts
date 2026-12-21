import { Negotiation } from "../telnet/negotiation.ts";
import { ECHO } from "../telnet/options/echo.ts";
import { END_OF_RECORD } from "../telnet/options/end-of-record.ts";
import {
  EOR,
  GA,
  IAC,
  Tokenizer,
  type TokenHandler,
  type Verb,
} from "../telnet/tokenizer.ts";
import type { BridgeContext } from "./options/context.ts";
import { bridgeOptions } from "./options/index.ts";
import { TypedLines, type Typed } from "./typed-lines.ts";

/** Calls arrive synchronously and in stream order. */
export interface PeerObserver {
  /** Bytes to send to the client now, ahead of anything sent after this call. */
  send(bytes: Uint8Array): void;
  /** The client entered a line. */
  typed(typed: Typed): void;
  /** The client reported the size of its window. */
  sized(columns: number, rows: number): void;
  /** Something the client sent was dropped. */
  diagnostic(message: string): void;
}

/**
 * The server end of one Telnet connection with a MUD client. Create a new one
 * for each connection, because no state carries over.
 */
export class TelnetPeer implements TokenHandler {
  readonly #observer: PeerObserver;
  readonly #tokenizer = new Tokenizer(this);
  readonly #lines = new TypedLines();
  readonly #options: Negotiation<BridgeContext>;
  readonly #encoder = new TextEncoder();
  #hidesInput = false;

  constructor(observer: PeerObserver) {
    this.#observer = observer;
    this.#options = new Negotiation(
      bridgeOptions,
      {
        sized: (columns, rows) => {
          observer.sized(columns, rows);
        },
      },
      {
        reply: (bytes) => {
          observer.send(bytes);
        },
        option: () => undefined,
        report: () => undefined,
        diagnostic: (message) => {
          observer.diagnostic(message);
        },
      },
    );
  }

  /** Whether the client agreed to see prompts marked with EOR, not GA. */
  get marksWithEor(): boolean {
    return this.#options.isEnabled("local", END_OF_RECORD);
  }

  /**
   * Whether the client is asked not to show what is typed, which it should do
   * once it agrees. Set it while the game hides input, as for a password.
   */
  get hidesInput(): boolean {
    return this.#hidesInput;
  }

  set hidesInput(hides: boolean) {
    this.#hidesInput = hides;
    this.#options.request("local", ECHO, hides);
  }

  /** The connection is open, so announce what the bridge supports. */
  start(): void {
    this.#options.start();
  }

  receive(bytes: Uint8Array): void {
    this.#tokenizer.push(bytes);
  }

  /** The client has gone. */
  end(): void {
    this.#tokenizer.end();
    this.#lines.end();
  }

  /** Send text as it is, with any escape sequences in it. */
  write(text: string): void {
    if (text === "") return;
    // A CR alone must be followed by NUL. UTF-8 never contains the byte 255,
    // so there is no IAC to escape.
    this.#observer.send(
      this.#encoder.encode(text.replace(/\r(?!\n)/g, "\r\0")),
    );
  }

  /** End the current line. */
  newline(): void {
    this.#observer.send(new Uint8Array([13, 10]));
  }

  /** Mark the text since the last line ending as a prompt. */
  prompt(): void {
    this.#observer.send(new Uint8Array([IAC, this.marksWithEor ? EOR : GA]));
  }

  data(bytes: Uint8Array): void {
    for (const typed of this.#lines.push(bytes)) this.#observer.typed(typed);
  }

  command(code: number): void {
    this.#lines.command(code);
  }

  negotiation(verb: Verb, option: number): void {
    this.#options.receive(verb, option);
  }

  subnegotiation(option: number, payload: Uint8Array): void {
    this.#options.subnegotiation(option, payload);
  }

  malformed(message: string): void {
    this.#observer.diagnostic(message);
  }
}
