import type { Clock } from "../clock.ts";
import { encodeLine, TelnetProtocol } from "../telnet/protocol.ts";
import {
  Upstream,
  type Dialer,
  type UpstreamState,
  type WriteOutcome,
} from "../transport/upstream.ts";
import {
  recordVersion,
  type EventBody,
  type SessionEvent,
  type Tail,
} from "./event.ts";
import { LineAssembler } from "./lines.ts";

export const maximumCommandBytes = 4 * 1024;

/**
 * How much of a read is processed before checking for room. Every byte can be a
 * line of its own, so even this much can become a megabyte of history.
 */
const sliceBytes = 4 * 1024;

export interface SessionOptions {
  /** Must be new for every run of the kernel. */
  readonly id: string;
  readonly dial: Dialer;
  readonly clock: Clock;
  /** Milliseconds since the Unix epoch. */
  readonly now: () => number;
  /** Receives every event in order. It must not call back into the session. */
  readonly record: (event: SessionEvent) => void;
  /**
   * Receives the unfinished line at the end of each read that changed it. It
   * must not call back into the session either.
   */
  readonly tail: (tail: Tail) => void;
  /**
   * Asked after some output was recorded. A promise holds the server back until
   * it settles. It must never depend on the server or the player.
   */
  readonly room?: () => Promise<void> | undefined;
}

export type SendResult =
  | { readonly accepted: false; readonly reason: "not-connected" }
  | {
      readonly accepted: true;
      /** The sequence number of the input event. */
      readonly seq: number;
      readonly outcome: Promise<WriteOutcome>;
    };

/** What belongs to one connection and is replaced with it. */
interface Conversation {
  readonly protocol: TelnetProtocol;
  readonly lines: LineAssembler;
  tail: Tail | undefined;
}

/**
 * Joins the connection to the protocol, and puts everything that happens into
 * one numbered sequence.
 */
export class Session {
  readonly #options: SessionOptions;
  readonly #upstream: Upstream;
  #conversation: Conversation | undefined;
  #seq = 0;
  #revision = 0;
  /** When the read being processed arrived. */
  #readAt = 0;
  #host = "";
  #port = 0;

  constructor(options: SessionOptions) {
    this.#options = options;
    this.#upstream = new Upstream({
      dial: options.dial,
      clock: options.clock,
      observer: {
        state: (state, generation) => {
          this.#connectionChanged(state, generation);
        },
        data: (bytes, generation) => {
          this.#readAt = this.#options.now();
          return this.#receive(bytes, generation);
        },
      },
    });
  }

  get state(): UpstreamState {
    return this.#upstream.state;
  }

  get generation(): number {
    return this.#upstream.generation;
  }

  /** The unfinished line as last published, if it has not ended. */
  get tail(): Tail | undefined {
    return this.#conversation?.tail;
  }

  /** Start a new connection. Throws unless the last one has closed. */
  connect(host: string, port: number): number {
    const { name } = this.#upstream.state;
    if (name === "idle" || name === "closed") {
      this.#host = host;
      this.#port = port;
    }
    return this.#upstream.connect(host, port);
  }

  disconnect(): void {
    this.#upstream.close();
  }

  /**
   * Send one command. The input event is recorded first, so anything the server
   * says in response has a higher sequence number. So does a line that was still
   * arriving, such as an unmarked prompt, though its time is earlier.
   */
  send(line: string): SendResult {
    const bytes = encodeLine(line);
    if (bytes.length > maximumCommandBytes)
      throw new RangeError(
        `a command is limited to ${maximumCommandBytes} bytes`,
      );
    if (this.#upstream.state.name !== "connected")
      return { accepted: false, reason: "not-connected" };
    const { generation } = this.#upstream;
    const seq = this.#record(
      generation,
      this.#conversation?.protocol.serverEchoes
        ? { kind: "input", omitted: "echo" }
        : { kind: "input", text: line },
    );
    const outcome = this.#upstream.write(generation, bytes).then((result) => {
      if (result !== "written")
        this.#record(generation, {
          kind: "input-failed",
          input: seq,
          outcome: result,
        });
      return result;
    });
    return { accepted: true, seq, outcome };
  }

  /** Runs without pausing unless there is no room. */
  #receive(bytes: Uint8Array, generation: number): undefined | Promise<void> {
    const conversation = this.#conversation;
    for (let at = 0; at < bytes.length; at += sliceBytes) {
      // The connection can end during a pause.
      if (conversation === undefined || conversation !== this.#conversation)
        return undefined;
      conversation.protocol.receive(bytes.subarray(at, at + sliceBytes));
      if (conversation.protocol.isHolding) conversation.lines.begin();
      this.#publishTail(generation);
      const pause = this.#options.room?.();
      if (pause === undefined) continue;
      const rest = bytes.slice(at + sliceBytes);
      return pause.then(() => this.#receive(rest, generation));
    }
    return undefined;
  }

  #connectionChanged(state: UpstreamState, generation: number): void {
    const [host, port] = [this.#host, this.#port];
    if (state.name === "connected") {
      this.#conversation = this.#converse(generation);
      this.#record(generation, {
        kind: "connection",
        state: "open",
        host,
        port,
      });
    } else if (state.name === "closed") {
      // Release any held text before saying that the connection ended.
      this.#conversation?.protocol.end();
      this.#conversation?.lines.close();
      this.#conversation = undefined;
      this.#record(generation, {
        kind: "connection",
        state: "closed",
        host,
        port,
        cause: state.cause,
      });
    }
  }

  #publishTail(generation: number): void {
    const conversation = this.#conversation;
    if (conversation === undefined) return;
    const content = conversation.lines.tail;
    // An empty tail needs no notice: the line that ended it was recorded.
    const last = conversation.tail;
    if (
      content.text === "" ||
      (content.text === last?.text &&
        content.controls?.length === last.controls?.length)
    )
      return;
    conversation.tail = {
      session: this.#options.id,
      generation,
      revision: ++this.#revision,
      time: new Date(conversation.lines.started ?? this.#readAt).toISOString(),
      ...content,
    };
    this.#options.tail(conversation.tail);
  }

  #converse(generation: number): Conversation {
    const record = (body: EventBody) => this.#record(generation, body);
    const lines = new LineAssembler(
      () => this.#readAt,
      ({ content, ending, started }) => {
        if (this.#conversation !== undefined)
          this.#conversation.tail = undefined;
        this.#record(generation, { kind: "line", ending, ...content }, started);
      },
    );
    const protocol = new TelnetProtocol({
      text: (text) => {
        lines.push(text);
      },
      control: (sequence, isWhole) => {
        lines.control(sequence, isWhole);
      },
      prompt: (signal) => {
        lines.prompt(signal);
      },
      option: (side, option, enabled) => {
        record({ kind: "option", side, option, enabled });
      },
      diagnostic: (message) => {
        record({ kind: "diagnostic", message });
      },
      // A reply that cannot be sent needs no event: the connection is ending,
      // and its closed event says why.
      reply: (bytes) => {
        void this.#upstream.write(generation, bytes);
      },
    });
    return { protocol, lines, tail: undefined };
  }

  #record(
    generation: number,
    body: EventBody,
    time = this.#options.now(),
  ): number {
    const seq = ++this.#seq;
    this.#options.record({
      v: recordVersion,
      session: this.#options.id,
      seq,
      time: new Date(time).toISOString(),
      generation,
      ...body,
    });
    return seq;
  }
}
