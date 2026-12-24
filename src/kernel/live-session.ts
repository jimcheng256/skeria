import { ECHO } from "../telnet/options/echo.ts";
import type { Clock } from "../clock.ts";
import type { Status } from "../service/messages.ts";
import type { ServedSession } from "../service/client.ts";
import type {
  Annotation,
  ActivityEvent,
  CallEvent,
  ClientLifecycle,
  ClientMessage,
  ClientOrigin,
  SessionEvent,
  Tail,
} from "../session/event.ts";
import type { Control } from "../session/control.ts";
import type { Window, WindowPolicy } from "../session/window.ts";
import type { ClientDescription } from "../telnet/description.ts";
import { Session, type Sender, type SendResult } from "../session/session.ts";
import { History } from "../storage/history.ts";
import type { RecordingHealth } from "../storage/recorder.ts";
import type {
  HistoryItem,
  HistoryStore,
  SessionInfo,
} from "../storage/store.ts";
import type {
  CloseCause,
  Dialer,
  UpstreamState,
} from "../transport/upstream.ts";

export interface LiveSessionOptions {
  readonly info: SessionInfo;
  readonly store: HistoryStore;
  readonly dial: Dialer;
  /** What to tell the server about this client, if not the usual. */
  readonly description?: ClientDescription;
  readonly window?: WindowPolicy;
  readonly clock: Clock;
  readonly now: () => number;
  /** For the kernel's own log. It must not call back into the session. */
  readonly log: (line: string) => void;
  readonly memoryBytes?: number;
}

/** The running session and its history, as clients see them. */
export class LiveSession implements ServedSession {
  readonly info: SessionInfo;
  readonly store: HistoryStore;
  readonly #history: History;
  readonly #session: Session;
  readonly #log: (line: string) => void;
  #inputHidden?: () => void;
  #changed = Promise.withResolvers<undefined>();
  #host = "";
  #port = 0;

  constructor(options: LiveSessionOptions) {
    const {
      info,
      store,
      dial,
      description,
      window,
      clock,
      now,
      log,
      memoryBytes,
    } = options;
    this.info = info;
    this.store = store;
    this.#log = log;
    this.#history = new History({
      store,
      session: info,
      clock,
      health: ({ state, reason, lost }) => {
        log(`history ${state}: ${reason ?? `${lost} events lost so far`}`);
        this.#notify();
      },
      ...(memoryBytes !== undefined && { memoryBytes }),
    });
    this.#session = new Session({
      id: info.id,
      dial,
      ...(description !== undefined && { description }),
      ...(window !== undefined && { window }),
      clock,
      now,
      record: (event) => {
        this.#history.record(event);
        if (
          event.kind === "option" &&
          event.option === ECHO &&
          event.side === "remote" &&
          event.enabled
        )
          this.#inputHidden?.();
        this.#logConnection(event);
        this.#notify();
      },
      tail: () => {
        this.#notify();
      },
      room: () => this.#history.room(),
    });
  }

  onInputHidden(listener: () => void): void {
    this.#inputHidden = listener;
  }

  get serverEchoes(): boolean {
    return this.#session.serverEchoes;
  }

  get latest(): number {
    return this.#history.latest;
  }

  get tail(): Tail | undefined {
    return this.#session.tail;
  }

  get control(): Control {
    return this.#session.control;
  }

  get window(): Window {
    return this.#session.window;
  }

  get recording(): RecordingHealth {
    return this.#history.health;
  }

  get generation(): number {
    return this.#session.generation;
  }

  get connection(): UpstreamState {
    return this.#session.state;
  }

  /** Settles at the next event, tail, or change of recording health. */
  get changed(): Promise<undefined> {
    return this.#changed.promise;
  }

  status(): Omit<Status, "clients" | "connected" | "pid"> {
    return {
      session: this.info.id,
      name: this.info.name,
      started: this.info.started,
      host: this.#host,
      port: this.#port,
      connection: this.#session.state,
      generation: this.#session.generation,
      controlled: this.control.isHeld,
      serverEchoes: this.#session.serverEchoes,
      window: {
        columns: this.window.applied.columns,
        rows: this.window.applied.rows,
        follow: this.window.policy.follow,
        presetColumns: this.window.policy.columns,
        presetRows: this.window.policy.rows,
      },
      latest: this.latest,
      written: this.#history.written,
      recording: this.recording,
    };
  }

  replay(after: number, through?: number): AsyncGenerator<HistoryItem> {
    return this.#history.replay(after, through);
  }

  connect(host: string, port: number): void {
    this.#session.connect(host, port);
    this.#host = host;
    this.#port = port;
  }

  /** End this connection, but not a later one. */
  disconnect(generation: number, client: ClientOrigin): boolean {
    const { name } = this.connection;
    if (
      generation !== this.#session.generation ||
      (name !== "connecting" && name !== "connected")
    )
      return false;
    this.#session.disconnect(client);
    return true;
  }

  send(text: string, sender: Sender): SendResult {
    return this.#session.send(text, sender);
  }

  sendGmcp(name: string, data: string | undefined, sender: Sender): SendResult {
    return this.#session.sendGmcp(name, data, sender);
  }

  commit(
    generation: number,
    revision: number,
    client: ClientOrigin,
  ): number | undefined {
    return this.#session.commit(generation, revision, client);
  }

  recordAnnotation(event: Annotation): number {
    return this.#session.recordAnnotation(event);
  }

  recordActivity(event: ActivityEvent): number {
    return this.#session.recordActivity(event);
  }

  recordCall(event: CallEvent): number {
    return this.#session.recordCall(event);
  }

  recordMessage(event: ClientMessage): number {
    return this.#session.recordMessage(event);
  }

  recordClient(event: ClientLifecycle): void {
    this.#session.recordClient(event);
  }

  /** Wait for the connection. Returns why there is none if it failed. */
  async opened(): Promise<CloseCause | undefined> {
    for (;;) {
      const state = this.#session.state;
      if (state.name === "connected") return undefined;
      if (state.name === "closed") return state.cause;
      await this.changed;
    }
  }

  /** Wait until there is no connection. */
  async ended(): Promise<void> {
    for (;;) {
      const { name } = this.#session.state;
      if (name === "closed" || name === "idle") return;
      await this.changed;
    }
  }

  /**
   * End the connection, record that, and write out the history. Returns whether
   * all of it was written.
   */
  async close(endClients?: () => void): Promise<boolean> {
    this.window.close();
    this.#session.disconnect();
    await this.ended();
    endClients?.();
    return this.#history.close();
  }

  #logConnection(event: SessionEvent): void {
    if (event.kind !== "connection") return;
    const { state, host, port } = event;
    const cause = state === "closed" ? `: ${JSON.stringify(event.cause)}` : "";
    this.#log(`connection ${state} ${host}:${port}${cause}`);
  }

  #notify(): void {
    const { resolve } = this.#changed;
    this.#changed = Promise.withResolvers<undefined>();
    resolve(undefined);
  }
}
