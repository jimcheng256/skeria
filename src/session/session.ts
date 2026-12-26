import type { Clock } from "../clock.ts";
import {
  defaultDescription,
  type ClientDescription,
} from "../telnet/description.ts";
import { GMCP, gmcpPayload } from "../telnet/options/gmcp.ts";
import { encodeSubnegotiation, IAC, NOP } from "../telnet/tokenizer.ts";
import type { Charset } from "../telnet/options/reports.ts";
import {
  encodeLine,
  TelnetProtocol,
  type ProtocolObserver,
} from "../telnet/protocol.ts";
import {
  Upstream,
  type Dialer,
  type UpstreamState,
  type WriteOutcome,
} from "../transport/upstream.ts";
import { Control, type Grant } from "./control.ts";
import {
  recordVersion,
  type Annotation,
  type ActivityEvent,
  type CallEvent,
  type ClientLifecycle,
  type ClientMessage,
  type ClientOrigin,
  type EventBody,
  type SessionEvent,
  type Tail,
} from "./event.ts";
import { LineAssembler } from "./lines.ts";
import { Window, type WindowPolicy } from "./window.ts";

export const maximumCommandBytes = 4 * 1024;

/**
 * How much of the write queue commands may fill when the server stops reading.
 * The rest is for protocol replies, because a full queue ends the connection.
 */
export const maximumCommandBacklog = 32 * 1024;

/**
 * How often to send a Telnet NOP, so that a router does not forget a quiet
 * connection, and a dead one is noticed.
 */
export const keepaliveMilliseconds = 60_000;

/**
 * How much of a read is processed before checking for room. Every byte can be a
 * line of its own, so even this much can become a megabyte of history.
 */
const sliceBytes = 4 * 1024;

export interface SessionOptions {
  /** Must be new for every run of the kernel. */
  readonly id: string;
  readonly dial: Dialer;
  /** What to tell the server about this client, if not the usual. */
  readonly description?: ClientDescription;
  /** How to decide the size of the window. Fixed at the description's size if absent. */
  readonly window?: WindowPolicy;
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
  | {
      readonly accepted: false;
      readonly reason: "not-connected" | "backlog" | "gmcp-off";
    }
  | {
      readonly accepted: true;
      /** The sequence number of the input event. */
      readonly seq: number;
      readonly outcome: Promise<WriteOutcome>;
    };

export interface Sender {
  readonly grant: Grant;
  readonly request: string;
  readonly causedBy?: number;
}

/** What belongs to one connection and is replaced with it. */
interface Conversation {
  readonly protocol: TelnetProtocol;
  readonly lines: LineAssembler;
  tail: Tail | undefined;
  /** Agreed with the server, if it asked. */
  charset: Charset | undefined;
}

/**
 * Joins the connection to the protocol, and puts everything that happens into
 * one numbered sequence.
 */
export class Session {
  readonly #options: SessionOptions;
  readonly #upstream: Upstream;
  readonly control: Control;
  readonly window: Window;
  #conversation: Conversation | undefined;
  #seq = 0;
  #revision = 0;
  /** Part of a read is waiting for room. */
  #isPaused = false;
  /** When the read being processed arrived. */
  #readAt = 0;
  #host = "";
  #port = 0;
  #disconnectingClient: ClientOrigin | undefined;
  #cancelKeepalive: (() => void) | undefined;

  constructor(options: SessionOptions) {
    this.#options = options;
    const { columns, rows } = options.description ?? defaultDescription;
    this.window = new Window(
      options.window ?? { follow: false, columns, rows },
      options.clock,
      (applied) => {
        this.#conversation?.protocol.resize(applied.columns, applied.rows);
      },
    );
    this.control = new Control(
      (body) => {
        this.#record(this.#upstream.generation, body);
      },
      (holder) => {
        this.window.controlled(holder);
      },
      options.clock,
    );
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

  disconnect(client?: ClientOrigin): void {
    if (this.state.name === "connecting" || this.state.name === "connected")
      this.#disconnectingClient = client;
    this.#upstream.close();
  }

  recordAnnotation(event: Annotation): number {
    return this.#record(this.generation, event);
  }

  recordActivity(event: ActivityEvent): number {
    return this.#record(this.generation, event);
  }

  recordCall(event: CallEvent): number {
    return this.#record(this.generation, event);
  }

  recordMessage(event: ClientMessage): number {
    return this.#record(this.generation, event);
  }

  recordClient(event: ClientLifecycle): void {
    this.#record(this.generation, event);
  }

  /**
   * Send one command. The input event is recorded first, so anything the server
   * says in response has a higher sequence number. So does a line that was still
   * arriving, such as an unmarked prompt, though its time is earlier.
   *
   * The caller checks that the sender has control. It is checked again when the
   * command leaves the queue.
   */
  send(line: string, sender?: Sender): SendResult {
    const bytes = encodeLine(line);
    // Changing the command into something else would be worse than refusing it.
    if (
      this.#conversation?.charset === "US-ASCII" &&
      bytes.some((byte) => byte > 127)
    )
      throw new RangeError("this game accepts only US-ASCII characters");
    return this.#submit(
      bytes,
      this.serverEchoes
        ? { kind: "input", omitted: "echo" }
        : { kind: "input", text: line },
      sender,
    );
  }

  /** Send one GMCP message, under the same rules as a command. */
  sendGmcp(name: string, data?: string, sender?: Sender): SendResult {
    const payload = gmcpPayload(name, data);
    const { protocol } = this.#conversation ?? {};
    if (protocol !== undefined && !protocol.speaksGmcp)
      return { accepted: false, reason: "gmcp-off" };
    const isOmitted = this.serverEchoes && data !== undefined;
    return this.#submit(
      encodeSubnegotiation(GMCP, payload),
      {
        kind: "gmcp",
        direction: "sent",
        package: name,
        ...(isOmitted ? { omitted: "echo" } : data !== undefined && { data }),
      },
      sender,
    );
  }

  #submit(
    bytes: Uint8Array,
    body: Extract<EventBody, { kind: "input" | "gmcp" }>,
    sender: Sender | undefined,
  ): SendResult {
    if (bytes.length > maximumCommandBytes)
      throw new RangeError(
        `a command is limited to ${maximumCommandBytes} bytes`,
      );
    if (this.#upstream.state.name !== "connected")
      return { accepted: false, reason: "not-connected" };
    if (this.#upstream.queuedBytes + bytes.length > maximumCommandBacklog)
      return { accepted: false, reason: "backlog" };
    const { generation } = this.#upstream;
    const client = sender?.grant.holder.origin?.();
    const seq = this.#record(generation, {
      ...(client && { client }),
      ...body,
      ...(sender && { grant: sender.grant.number, request: sender.request }),
      ...(sender?.causedBy !== undefined && { causedBy: sender.causedBy }),
    });
    const isAllowed = () => {
      this.control.expire();
      return sender?.grant.isTaken !== true;
    };
    const write = this.#upstream.write(generation, bytes, isAllowed);
    const outcome = write.then((result) => {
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

  /** Whether the server handles echo now, as it does for passwords. */
  get serverEchoes(): boolean {
    return this.#conversation?.protocol.serverEchoes ?? false;
  }

  /**
   * Finish the unfinished line, because a client recognized it as a prompt.
   * Returns the number of its event. Does nothing if this is not exactly the
   * line that the client saw, so a late request cannot divide a line.
   */
  commit(
    generation: number,
    revision: number,
    client?: ClientOrigin,
  ): number | undefined {
    const conversation = this.#conversation;
    if (
      conversation?.tail?.generation !== generation ||
      conversation.tail.revision !== revision ||
      conversation.protocol.isHolding ||
      this.#isPaused
    )
      return undefined;
    conversation.lines.commit(client);
    return this.#seq;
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
      this.#isPaused = rest.length > 0;
      return pause.then(() => {
        this.#isPaused = false;
        return this.#receive(rest, generation);
      });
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
      this.#conversation.protocol.start();
      this.#keepAlive(generation);
    } else if (state.name === "closed") {
      this.#cancelKeepalive?.();
      this.#cancelKeepalive = undefined;
      // Release any held text before saying that the connection ended.
      this.#conversation?.protocol.end();
      this.#conversation?.lines.close();
      this.#conversation = undefined;
      const client =
        state.cause.kind === "requested"
          ? this.#disconnectingClient
          : undefined;
      this.#disconnectingClient = undefined;
      this.#record(generation, {
        kind: "connection",
        state: "closed",
        host,
        port,
        cause: state.cause,
        ...(client && { client }),
      });
      this.control.end();
    }
  }

  /**
   * Send a NOP at intervals. A server that has never negotiated might take it
   * for input. If something is still waiting to be sent, that does the job, and
   * more would only fill the queue.
   */
  #keepAlive(generation: number): void {
    this.#cancelKeepalive = this.#options.clock.schedule(
      keepaliveMilliseconds,
      () => {
        this.#keepAlive(generation);
        if (
          this.#conversation?.protocol.hasNegotiated === true &&
          this.#upstream.queuedBytes === 0
        )
          void this.#upstream.write(generation, new Uint8Array([IAC, NOP]));
      },
    );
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
      ({ content, ending, started, client }) => {
        if (this.#conversation !== undefined)
          this.#conversation.tail = undefined;
        this.#record(
          generation,
          { kind: "line", ending, ...content, ...(client && { client }) },
          started,
        );
      },
    );
    const conversation: Pick<Conversation, "tail" | "charset"> = {
      tail: undefined,
      charset: undefined,
    };
    const observer: ProtocolObserver = {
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
      report: (report) => {
        if (report.kind === "charset") conversation.charset = report.charset;
        if (report.kind === "window") {
          const client = this.window.lender?.origin?.();
          record({
            ...report,
            lent: this.window.applied.lent,
            ...(client && { client }),
          });
        } else record(report);
      },
      diagnostic: (message) => {
        record({ kind: "diagnostic", message });
      },
      // A reply that cannot be sent needs no event: the connection is ending,
      // and its closed event says why.
      reply: (bytes) => {
        void this.#upstream.write(generation, bytes);
      },
    };
    const { columns, rows } = this.window.applied;
    const protocol = new TelnetProtocol(observer, {
      ...(this.#options.description ?? defaultDescription),
      columns,
      rows,
    });
    return Object.assign(conversation, { protocol, lines });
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
