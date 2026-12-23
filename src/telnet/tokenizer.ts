/** Telnet framing from RFC 854 and 855. It knows nothing about options. */

export const IAC = 255;
export const DONT = 254;
export const DO = 253;
export const WONT = 252;
export const WILL = 251;
const SB = 250;
export const GA = 249;
/** Does nothing. The other end drops it. */
export const NOP = 241;
const SE = 240;
/** End of record, from RFC 885. */
export const EOR = 239;

export type Verb = typeof WILL | typeof WONT | typeof DO | typeof DONT;

export const maximumSubnegotiationBytes = 64 * 1024;

/** Frame a payload, escaping every IAC in it. */
export function encodeSubnegotiation(
  option: number,
  payload: readonly number[],
): Uint8Array {
  const escaped = payload.flatMap((byte) => (byte === IAC ? [IAC, IAC] : byte));
  return new Uint8Array([IAC, SB, option, ...escaped, IAC, SE]);
}

/** Calls arrive synchronously and in stream order. */
export interface TokenHandler {
  /** Application bytes, unescaped. A view that is valid only during the call. */
  data(bytes: Uint8Array): void;
  /** Any two-byte command, such as GA. */
  command(code: number): void;
  negotiation(verb: Verb, option: number): void;
  subnegotiation(option: number, payload: Uint8Array): void;
  /** Something was dropped. Parsing continues. */
  malformed(message: string): void;
}

type State =
  | "data"
  | "command"
  | "option"
  | "subnegotiation-option"
  | "subnegotiation"
  | "subnegotiation-command";

function isVerb(code: number): code is Verb {
  return code >= WILL && code <= DONT;
}

/**
 * Splits a server's byte stream into application data and Telnet controls. Where
 * reads begin and end changes only how data is divided between calls.
 */
export class Tokenizer {
  #state: State = "data";
  #verb: Verb = DONT;
  #option = 0;
  #payload: number[] = [];
  #overflowed = false;
  readonly #handler: TokenHandler;

  constructor(handler: TokenHandler) {
    this.#handler = handler;
  }

  push(bytes: Uint8Array): void {
    let index = 0;
    while (index < bytes.length) {
      if (this.#state === "data") {
        const end = bytes.indexOf(IAC, index);
        if (end === -1) {
          this.#handler.data(bytes.subarray(index));
          return;
        }
        if (end > index) this.#handler.data(bytes.subarray(index, end));
        this.#state = "command";
        index = end + 1;
      } else {
        this.#control(bytes[index] as number);
        index++;
      }
    }
  }

  /** Report a control sequence that the end of the stream cut short. */
  end(): void {
    if (this.#state !== "data")
      this.#handler.malformed("the stream ended inside a Telnet control");
    this.#state = "data";
    this.#payload = [];
  }

  #control(byte: number): void {
    switch (this.#state) {
      case "command":
        this.#command(byte);
        break;
      case "option":
        this.#state = "data";
        this.#handler.negotiation(this.#verb, byte);
        break;
      case "subnegotiation-option":
        this.#option = byte;
        this.#payload = [];
        this.#overflowed = false;
        this.#state = "subnegotiation";
        break;
      case "subnegotiation":
        if (byte === IAC) this.#state = "subnegotiation-command";
        else this.#keep(byte);
        break;
      case "subnegotiation-command":
        this.#subnegotiationCommand(byte);
        break;
    }
  }

  #command(byte: number): void {
    this.#state = "data";
    if (byte === IAC) this.#handler.data(new Uint8Array([IAC]));
    else if (isVerb(byte)) {
      this.#verb = byte;
      this.#state = "option";
    } else if (byte === SB) this.#state = "subnegotiation-option";
    else this.#handler.command(byte);
  }

  #subnegotiationCommand(byte: number): void {
    if (byte === IAC) {
      this.#state = "subnegotiation";
      this.#keep(IAC);
      return;
    }
    const payload = new Uint8Array(this.#payload);
    this.#payload = [];
    if (byte === SE) {
      this.#state = "data";
      if (!this.#overflowed)
        this.#handler.subnegotiation(this.#option, payload);
      return;
    }
    // The terminator is missing. Take this as a new command, so one bad
    // message cannot swallow everything that follows it.
    this.#handler.malformed(
      `subnegotiation ${this.#option} was interrupted by command ${byte}`,
    );
    this.#command(byte);
  }

  #keep(byte: number): void {
    if (this.#overflowed) return;
    if (this.#payload.length < maximumSubnegotiationBytes) {
      this.#payload.push(byte);
      return;
    }
    this.#overflowed = true;
    this.#payload = [];
    this.#handler.malformed(
      `subnegotiation ${this.#option} exceeded ${maximumSubnegotiationBytes} bytes`,
    );
  }
}
