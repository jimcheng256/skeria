import type { Control, Grant, Holder } from "../session/control.ts";
import type { Window } from "../session/window.ts";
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
import { LineTooLongError, readPieces, splitLines } from "../split-lines.ts";
import type { RecordingHealth } from "../storage/recorder.ts";
import type {
  HistoryItem,
  HistoryStore,
  SessionInfo,
} from "../storage/store.ts";
import {
  maximumActivities,
  maximumUpdates,
  type Activities,
  type ActivityOwner,
} from "./activities.ts";
import type { CallParty, Calls, NamedParty } from "./calls.ts";
import type { Completions } from "./completions.ts";
import type { OfferedCommand } from "./commands.ts";
import type { Sender, SendResult } from "../session/session.ts";
import type { ByteStreams, UpstreamState } from "../transport/upstream.ts";
import {
  encodeMessage,
  directedEphemeral,
  maximumRequestBytes,
  parseRequest,
  RequestError,
  type DraftMode,
  type DraftSnapshot,
  type EventFilter,
  type InputSuggestion,
  type Message,
  type Request,
  type Status,
  type TopicHints,
} from "./messages.ts";

/** The running session, as clients may use it. */
export interface ServedSession {
  readonly info: SessionInfo;
  readonly store: HistoryStore;
  readonly latest: number;
  readonly tail: Tail | undefined;
  readonly recording: RecordingHealth;
  /** Settles at the next change to any of these. */
  readonly changed: Promise<undefined>;
  replay(after: number, through?: number): AsyncGenerator<HistoryItem>;

  readonly connection: UpstreamState;
  readonly serverEchoes: boolean;
  readonly generation: number;
  readonly control: Control;
  readonly window: Window;
  /** Throws a RangeError if the text cannot be a command. */
  send(text: string, sender: Sender): SendResult;
  /** The same, for a GMCP message. */
  sendGmcp(name: string, data: string | undefined, sender: Sender): SendResult;
  /** Returns the number of the line, or undefined if the tail has changed. */
  commit(
    generation: number,
    revision: number,
    client: ClientOrigin,
  ): number | undefined;
  disconnect(generation: number, client: ClientOrigin): boolean;
  recordAnnotation(event: Annotation): number;
  recordMessage(event: ClientMessage): number;
  recordActivity(event: ActivityEvent): number;
  recordCall(event: CallEvent): number;
  recordClient(event: ClientLifecycle): void;
}

export interface ClientOptions {
  /**
   * The next client number. Called once, when the connection first takes
   * part in the session.
   */
  readonly peers: () => Iterable<Client>;
  readonly nextNumber: () => number;
  readonly reserveBytes: (bytes: number) => (() => void) | undefined;
  readonly takeNumber: () => number;
  readonly streams: ByteStreams;
  /** Drop the connection, releasing blocked reads and writes. */
  readonly close: () => void;
  readonly session: ServedSession;
  readonly status: () => Status;
  readonly drafts: () => Iterable<DraftSnapshot>;
  readonly publishDraft: (snapshot: DraftSnapshot) => void;
  readonly forwardSuggestion: (
    request: SuggestRequest,
    client: ClientOrigin,
  ) => string;
  readonly activities: Activities;
  readonly calls: Calls;
  readonly completions: Completions;
  /** The client with this number, if it is connected and takes part. */
  readonly find: (number: number) => Client | undefined;
  /** What every client offers, without those that offer nothing. */
  readonly offers: () => Extract<Message, { type: "commands" }>["clients"];
  /** Something about the offers has changed. */
  readonly offersChanged: () => void;
}

/**
 * How many notices can wait for a client. One that takes none for so long has
 * stopped reading.
 */
const maximumNotices = 256;

/** How much is encoded before waiting for the client to take it. */
const batchLength = 64 * 1024;
/** How many events are looked at before letting other work run. */
const batchEvents = 500;
const historyPositions = 2_000;
const historyReplyBytes = 256 * 1024;
const historyYieldItems = 32;

const refusals = {
  "not-connected": "not connected to the game",
  backlog: "the game is not reading, and too many commands are waiting",
  "gmcp-off": "the game has not turned on GMCP",
};

type Subscribe = Extract<Request, { op: "subscribe" }>;
type SuggestRequest = Extract<Request, { op: "suggest-input" }>;
type HistoryRequest = Extract<Request, { op: "history" }>;
type HistoryRead = HistoryRequest | Extract<Request, { op: "get-event" }>;
type HistoryPage = Extract<Message, { type: "history" }>;

interface Subscription {
  ephemeral?: EventFilter;
  cancelled: boolean;
  /** Wakes a subscription that is waiting for something new. */
  wake: PromiseWithResolvers<undefined>;
  readonly inputDrafts?: DraftMode;
  readonly drafts: Map<
    number,
    { clear?: DraftSnapshot; latest?: DraftSnapshot }
  >;
  readonly suggestions: InputSuggestion[];
  /** Whether to tell the client again what is offered. */
  offersAreNew: boolean;
  readonly watchesCommands: boolean;
  /**
   * Which activities are running is sent once, and after it what happens to
   * them, whatever kinds of events were asked for.
   */
  activities?: "new" | "sent";
  done: Promise<void>;
}

function matchesTopic(topic: string, { topics }: EventFilter): boolean {
  return (
    topics === undefined ||
    topics.some((prefix) => topic === prefix || topic.startsWith(prefix + "."))
  );
}

function matchesFilter(event: SessionEvent, filter: EventFilter): boolean {
  const { kinds } = filter;
  if (kinds !== undefined && !kinds.has(event.kind)) return false;
  return (
    (event.kind !== "message" && event.kind !== "annotation") ||
    matchesTopic(event.topic, filter)
  );
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * One connected client. A subscription is only a position in the history, and
 * it moves on when the client has taken what came before. So a slow client
 * costs one batch of memory, misses nothing, and delays no one else.
 */
export class Client implements CallParty, ActivityOwner {
  readonly #options: ClientOptions;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #encoder = new TextEncoder();
  #written: Promise<void> = Promise.resolve();
  #subscription: Subscription | undefined;
  #readingHistory = false;
  #draftRevision = 0;
  #topics: TopicHints | undefined;
  #commands: readonly OfferedCommand[] = [];
  #notices = 0;
  #pendingBytes = 0;
  #pendingViews = 0;
  #ephemeralBurst = 0;
  #broadcastStart = 0;
  /** The latest progress of each call that has not been sent yet. */
  readonly #progress = new Map<number, string>();
  #draft: DraftSnapshot | undefined;
  #stopping = false;
  #left = false;
  #name: string | undefined;
  /** Given when the connection first takes part. Questions alone never do. */
  #number: number | undefined;
  readonly #holder: Holder;

  constructor(options: ClientOptions) {
    this.#options = options;
    this.#holder = {
      origin: () => this.#takePart(),
      challenge: (grant, nonce) => {
        this.notify({ type: "challenge", grant, nonce });
      },
      lost: (grant, loss) => {
        this.#send({ type: "revoked", grant, ...loss }).catch(() => undefined);
      },
    };
    this.#writer = options.streams.writable.getWriter();
  }

  /** Undefined until the connection takes part in the session. */
  get origin(): ClientOrigin | undefined {
    const number = this.#number;
    if (number === undefined) return undefined;
    return { number, ...(this.#name !== undefined && { name: this.#name }) };
  }

  /**
   * The connection does something that can cause an event or that other
   * clients can see, so it needs a number if it has none yet.
   */
  #takePart(): ClientOrigin {
    this.#number ??= this.#options.takeNumber();
    return {
      number: this.#number,
      ...(this.#name !== undefined && { name: this.#name }),
    };
  }

  get connected(): boolean {
    return !this.#left;
  }

  get topics(): TopicHints | undefined {
    return this.#topics;
  }

  /** What it offers to the other clients. */
  get commands(): readonly OfferedCommand[] {
    return this.connected ? this.#commands : [];
  }

  /** If it wants to know what is offered, tell it that this has changed. */
  offersChanged(): void {
    const subscription = this.#subscription;
    if (subscription?.watchesCommands !== true) return;
    subscription.offersAreNew = true;
    this.#wake(subscription);
  }

  notify(message: Message): void {
    if (this.#notices >= maximumNotices) {
      this.close();
      return;
    }
    this.#notices++;
    this.#send(message)
      .catch(() => undefined) // It has left.
      .finally(() => {
        this.#notices--;
      });
  }

  notifyProgress(call: number, text: string): void {
    const isWaiting = this.#progress.has(call);
    this.#progress.set(call, text);
    if (isWaiting) return;
    // By the time that the client has read what came before, there may be more.
    void this.#written
      .then(() => {
        const latest = this.#progress.get(call);
        if (latest === undefined) return;
        this.#progress.delete(call);
        return this.#send({ type: "call-progress", call, text: latest });
      })
      .catch(() => undefined);
  }

  forgetProgress(call: number): void {
    this.#progress.delete(call);
  }

  get inputDrafts(): DraftMode | undefined {
    return this.connected && !this.#subscription?.cancelled
      ? this.#subscription?.inputDrafts
      : undefined;
  }

  get draft(): DraftSnapshot | undefined {
    return this.inputDrafts === "edit" ? this.#draft : undefined;
  }

  queueDraft(snapshot: DraftSnapshot): void {
    const subscription = this.#subscription;
    if (
      subscription === undefined ||
      this.inputDrafts === undefined ||
      snapshot.client.number === this.#number
    )
      return;
    const number = snapshot.client.number;
    const previous = subscription.drafts.get(number);
    // Disconnected publishers can accumulate if the reader stops taking bytes.
    if (previous === undefined && subscription.drafts.size >= 64) {
      this.close();
      return;
    }
    subscription.drafts.set(
      number,
      snapshot.text === null
        ? { clear: snapshot }
        : { ...previous, latest: snapshot },
    );
    this.#wake(subscription);
  }

  queueSuggestion(suggestion: InputSuggestion): boolean {
    const subscription = this.#subscription;
    if (
      subscription === undefined ||
      this.inputDrafts !== "edit" ||
      subscription.suggestions.length >= 16
    )
      return false;
    subscription.suggestions.push(suggestion);
    this.#wake(subscription);
    return true;
  }

  hideDrafts(): void {
    this.#withdrawDraft();
    this.#subscription?.suggestions.splice(0);
  }

  #withdrawDraft(): void {
    if (this.#draft === undefined) return;
    const { client, revision } = this.#draft;
    this.#draft = undefined;
    this.#options.publishDraft({
      type: "input-draft",
      client,
      revision,
      text: null,
    });
  }

  #wake(subscription: Subscription): void {
    subscription.wake.resolve(undefined);
    subscription.wake = Promise.withResolvers<undefined>();
  }

  get controlling(): boolean {
    return this.#options.session.control.holder === this.#holder;
  }

  /** Record departure and stop accepting requests. The socket can still deliver history. */
  leave(): void {
    if (this.#left) return;
    this.#left = true;
    this.#withdrawDraft();
    const { session, calls, offersChanged } = this.#options;
    calls.leave(this);
    this.#options.activities.leave(this);
    this.#options.completions.leave(this);
    if (this.#commands.length > 0) offersChanged();
    session.control.release(this.#holder, true);
    session.window.forget(this.#holder);
    // A name is given only by identifying, which gives a number, too.
    const origin = this.origin;
    if (origin?.name !== undefined) {
      const { number, name } = origin;
      session.recordClient({
        kind: "client",
        state: "left",
        client: { number, name },
      });
    }
  }

  /** Serve the client until it leaves or `stop` has finished. */
  async run(): Promise<void> {
    const { info, latest } = this.#options.session;
    try {
      await this.#send({
        type: "hello",
        capabilities: {
          maximumRequestBytes,
          directedEphemeral,
          ephemeralBroadcast: true,
          expectedGrant: true,
          controlLease: true,
        },
        session: info.id,
        name: info.name,
        latest,
      });
      // Each request is answered before the next one is read.
      const pieces = readPieces(this.#options.streams.readable);
      for await (const { bytes } of splitLines(pieces, maximumRequestBytes))
        await this.#answer(bytes);
    } catch (error) {
      if (error instanceof LineTooLongError && !this.#stopping)
        await this.#send({
          type: "error",
          code: "bad-request",
          message: error.message,
        });
      else if (!this.#stopping) throw error;
    } finally {
      this.#stopping = true;
      this.#options.close();
      this.leave();
      await this.#unsubscribe().catch(() => undefined);
    }
  }

  /**
   * Send what is left, say goodbye and disconnect. A client that does not read
   * can make this wait forever, so the caller needs a deadline.
   */
  async stop(): Promise<void> {
    this.#stopping = true;
    try {
      this.#subscription?.wake.resolve(undefined);
      await this.#subscription?.done;
      const { latest, written } = this.#options.status();
      const unsaved = latest - written;
      await this.#send({ type: "bye", ...(unsaved > 0 && { unsaved }) });
    } finally {
      this.#options.close();
    }
  }

  /** Disconnect at once, releasing anything that waits. */
  close(): void {
    this.#options.close();
  }

  /** Writes go out one at a time, in the order of the calls. */
  #write(text: string): Promise<void> {
    return this.#writeBytes(this.#encoder.encode(text));
  }

  #writeBytes(bytes: Uint8Array): Promise<void> {
    this.#written = this.#written.then(() => this.#writer.write(bytes));
    return this.#written;
  }

  #acceptsEphemeral(topic: string): boolean {
    const sub = this.#subscription;
    return (
      this.connected &&
      !this.#stopping &&
      sub !== undefined &&
      !sub.cancelled &&
      sub.ephemeral !== undefined &&
      matchesTopic(topic, sub.ephemeral)
    );
  }

  #queueEphemeral(
    request: Extract<Request, { op: "message"; ephemeral: true }>,
  ): Extract<Message, { type: "queued" }> {
    const { id, to, topic, data } = request;
    if (to === "broadcast") {
      const peers = [...this.#options.peers()].filter(
        (peer) => peer !== this && peer.#acceptsEphemeral(topic),
      );
      const client = this.#takePart();
      let accepted = 0;
      if (peers.length) {
        // Encode once, charge each writer independently. Rotate the first
        // eligible peer so aggregate pressure does not favor early sockets.
        const bytes = this.#encoder.encode(
          encodeMessage({ type: "ephemeral", client, to, topic, data }),
        );
        const start = this.#broadcastStart % peers.length;
        this.#broadcastStart = (start + 1) % peers.length;
        for (const peer of [...peers.slice(start), ...peers.slice(0, start)])
          if (peer.#enqueueView(bytes)) accepted++;
      }
      return { type: "queued", id, accepted, skipped: peers.length - accepted };
    }
    const peer = this.#options.find(to);
    if (!peer)
      throw new RequestError("unknown-client", "no connected recipient", id);
    if (!peer.#acceptsEphemeral(topic))
      throw new RequestError(
        "not-ready",
        "recipient has no matching live ephemeral subscription",
        id,
      );
    // Reserve before assigning a participant number. No other request can
    // take the number during this synchronous operation.
    const client = this.origin ?? { number: this.#options.nextNumber() };
    const bytes = this.#encoder.encode(
      encodeMessage({ type: "ephemeral", client, to, topic, data }),
    );
    if (!peer.#enqueueView(bytes))
      throw new RequestError(
        "backlog",
        "ephemeral output budget exhausted",
        id,
      );
    this.#takePart();
    return { type: "queued", id };
  }

  #enqueueView(bytes: Uint8Array): boolean {
    const size = bytes.length;
    if (
      this.#pendingViews >= maximumNotices ||
      this.#pendingBytes + size > directedEphemeral.maximumPendingBytes
    )
      return false;
    const release = this.#options.reserveBytes(size);
    if (!release) return false;
    this.#pendingViews++;
    this.#pendingBytes += size;
    const finish = () => {
      this.#pendingViews--;
      this.#pendingBytes -= size;
      release();
    };
    void this.#writeBytes(bytes).then(finish, () => {
      finish();
      this.close();
    });
    return true;
  }

  #send(message: Message): Promise<void> {
    return this.#write(encodeMessage(message));
  }

  async #answer(bytes: Uint8Array): Promise<void> {
    if (this.#left) return;
    try {
      await this.#perform(parseRequest(bytes));
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      const { code, id, message } = error;
      await this.#send({
        type: "error",
        ...(id !== undefined && { id }),
        code,
        message,
      });
    }
  }

  async #perform(request: Request): Promise<void> {
    const { id, op } = request;
    switch (op) {
      case "status":
        await this.#send({ type: op, id, status: this.#options.status() });
        break;
      case "identify": {
        const { name } = request;
        const { session } = this.#options;
        const { number } = this.#takePart();
        if (name !== this.#name) {
          this.#name = name;
          session.recordClient({
            kind: "client",
            state: "identified",
            client: { number, name },
          });
          if (this.#commands.length > 0) this.#options.offersChanged();
        }
        await this.#send({ type: "identified", id, client: number });
        break;
      }
      case "sessions":
        try {
          const sessions = await this.#options.session.store.sessions();
          await this.#send({ type: op, id, sessions });
        } catch (error) {
          throw storageError(error, id);
        }
        break;
      case "subscribe":
        this.#takePart();
        await this.#subscribe(request);
        break;
      case "history":
      case "get-event":
        this.#startHistory(request);
        break;
      case "unsubscribe":
        if (!(await this.#unsubscribe()))
          throw new RequestError("not-subscribed", "nothing to end", id);
        await this.#send({ type: "unsubscribed", id });
        break;
      case "acquire":
        if (request.expectedGrant === undefined) this.#takePart();
        await this.#acquire(
          id,
          request.takeover,
          request.expectedGrant,
          request.lease,
        );
        break;
      case "renew":
        if (
          !this.#options.session.control.renew(
            this.#holder,
            request.grant,
            request.nonce,
          )
        )
          throw new RequestError("not-in-control", "no matching challenge", id);
        await this.#send({ type: "renewed", id, grant: request.grant });
        break;
      case "release":
        this.#requireGrant(id, request.grant);
        this.#options.session.control.release(this.#holder);
        await this.#send({ type: "released", id });
        break;
      case "send":
        this.#requirePast(id, request.causedBy);
        await this.#submit(id, request.grant, (sender) =>
          this.#options.session.send(request.text, {
            ...sender,
            ...(request.causedBy !== undefined && {
              causedBy: request.causedBy,
            }),
          }),
        );
        break;
      case "message": {
        if ("ephemeral" in request) {
          if (++this.#ephemeralBurst === 32) {
            this.#ephemeralBurst = 0;
            await nextTurn();
            if (this.#left) return;
          }
          await this.#send(this.#queueEphemeral(request));
          break;
        }
        const { to, topic, text, replyTo } = request;
        const { session, status } = this.#options;
        if (
          to !== "broadcast" &&
          !status().connected.some(({ number }) => number === to)
        )
          throw new RequestError(
            "unknown-client",
            `no connected client ${to}`,
            id,
          );
        if (replyTo !== undefined && replyTo > session.latest)
          throw new RequestError(
            "bad-position",
            '"replyTo" is past the newest event',
            id,
          );
        const seq = session.recordMessage({
          kind: "message",
          client: this.#takePart(),
          to,
          topic,
          text,
          ...(replyTo !== undefined && { replyTo }),
        });
        await this.#send({ type: "posted", id, seq });
        break;
      }
      case "advertise-topics": {
        const { topics } = request;
        this.#topics =
          topics.message === undefined && topics.annotation === undefined
            ? undefined
            : topics;
        const client =
          this.#topics === undefined ? this.#number : this.#takePart().number;
        await this.#send({
          type: "topics-advertised",
          id,
          ...(client !== undefined && { client }),
        });
        break;
      }
      case "offer-commands": {
        const { commands } = request;
        const hadSome = this.#commands.length > 0;
        this.#commands = commands;
        const hasSome = commands.length > 0;
        const client = hasSome ? this.#takePart().number : this.#number;
        if (hadSome || hasSome) this.#options.offersChanged();
        await this.#send({
          type: "commands-offered",
          id,
          ...(client !== undefined && { client }),
        });
        break;
      }
      case "call":
        await this.#call(request);
        break;
      case "complete":
        this.#complete(request);
        break;
      case "offer-completions": {
        const { completion, items } = request;
        if (!this.#options.completions.answer(this, completion, items))
          throw new RequestError(
            "unknown-completion",
            "that is not open any more, or not for this client",
            id,
          );
        await this.#send({ type: "completions-offered", id });
        break;
      }
      case "reply":
      case "progress":
      case "cancel": {
        const { call } = request;
        const { calls } = this.#options;
        const isTaken =
          request.op === "reply"
            ? calls.reply(
                this,
                call,
                request.outcome,
                request.text,
                request.data,
              )
            : request.op === "progress"
              ? calls.progress(this, call, request.text)
              : calls.cancel(this, call);
        if (!isTaken)
          throw new RequestError(
            "unknown-call",
            `call ${call} is not open, or not for this client`,
            id,
          );
        await this.#send({ type: "call-updated", id, call });
        break;
      }
      case "start-activity": {
        const { type, causedBy, status } = request;
        const { activities } = this.#options;
        this.#requirePast(id, causedBy);
        const activity = activities.start(this, this.#takePart(), {
          type,
          ...(causedBy !== undefined && { causedBy }),
          status,
        });
        if (activity === undefined)
          throw new RequestError(
            "too-many-activities",
            `at most ${maximumActivities} can be running`,
            id,
          );
        await this.#send({ type: "activity-started", id, activity });
        break;
      }
      case "update-activity":
      case "end-activity":
      case "stop-activity":
        await this.#changeActivity(request);
        break;
      case "annotate": {
        const { session } = this.#options;
        const { target, topic, data } = request;
        const item = await this.#entryAt(target).catch((error: unknown) => {
          throw storageError(error, id);
        });
        if (this.#left) break;
        if (item?.type !== "event")
          throw new RequestError(
            "unknown-target",
            `no journal entry ${target}`,
            id,
          );
        const seq = session.recordAnnotation({
          kind: "annotation",
          client: this.#takePart(),
          target,
          topic,
          data,
        });
        await this.#send({ type: "annotated", id, seq });
        break;
      }
      case "input-draft": {
        const { revision, text, appliedSuggestion } = request;
        if (this.inputDrafts !== "edit")
          throw new RequestError(
            "not-an-editor",
            "subscribe as an editor first",
            id,
          );
        if (text !== null && this.#options.session.serverEchoes)
          throw new RequestError(
            "input-hidden",
            "the game is hiding input",
            id,
          );
        if (revision <= this.#draftRevision)
          throw new RequestError(
            "stale-draft",
            "the revision must increase",
            id,
          );
        this.#draftRevision = revision;
        const snapshot: DraftSnapshot = {
          type: "input-draft",
          client: this.#takePart(),
          revision,
          text,
          ...(appliedSuggestion !== undefined && { appliedSuggestion }),
        };
        this.#draft = text === null ? undefined : snapshot;
        this.#options.publishDraft(snapshot);
        await this.#send({ type: "draft-shared", id, revision });
        break;
      }
      case "suggest-input": {
        if (this.#options.session.serverEchoes)
          throw new RequestError(
            "input-hidden",
            "the game is hiding input",
            id,
          );
        const suggestion = this.#options.forwardSuggestion(
          request,
          this.#takePart(),
        );
        await this.#send({ type: "suggestion-forwarded", id, suggestion });
        break;
      }
      case "gmcp":
        await this.#submit(id, request.grant, (sender) =>
          this.#options.session.sendGmcp(request.package, request.data, sender),
        );
        break;
      case "commit": {
        const { generation, revision } = request;
        const seq = this.#options.session.commit(
          generation,
          revision,
          this.#takePart(),
        );
        if (seq === undefined)
          throw new RequestError("stale-tail", "the line has changed", id);
        await this.#send({ type: "committed", id, seq });
        break;
      }
      case "resize": {
        this.#takePart();
        const size = request.columns === undefined ? undefined : request;
        const applied = this.#options.session.window.lend(this.#holder, size);
        await this.#send({ type: "resized", id, applied });
        break;
      }
      case "disconnect":
        if (
          !this.#options.session.disconnect(
            request.generation,
            this.#takePart(),
          )
        )
          throw new RequestError(
            "not-connected",
            "that connection has ended",
            id,
          );
        await this.#send({ type: "disconnecting", id });
        break;
    }
  }

  async #changeActivity(
    request: Extract<
      Request,
      { op: "update-activity" | "end-activity" | "stop-activity" }
    >,
  ): Promise<void> {
    const { id, activity } = request;
    const { activities } = this.#options;
    let isKnown: boolean;
    if (request.op === "update-activity") {
      const result = activities.update(this, activity, request.status);
      if (result === "too-many")
        throw new RequestError(
          "too-many-updates",
          `at most ${maximumUpdates} in a second for each activity`,
          id,
        );
      isKnown = result === "updated";
    } else if (request.op === "end-activity") {
      const { outcome, causedBy, summary, reason, data } = request;
      this.#requirePast(id, causedBy);
      isKnown = activities.end(this, activity, outcome, {
        ...(causedBy !== undefined && { causedBy }),
        ...(summary !== undefined && { summary }),
        ...(reason !== undefined && { reason }),
        ...(data !== undefined && { data }),
      });
    } else
      isKnown =
        activities.list().some((one) => one.activity === activity) &&
        activities.requestStop(this.#takePart(), activity, request.reason);
    if (!isKnown)
      throw new RequestError(
        "unknown-activity",
        `activity ${activity} is not running, or not this client's`,
        id,
      );
    await this.#send({ type: "activity-updated", id, activity });
  }

  /** The client that is addressed, and its command. */
  #offered({
    id,
    to,
    command: wanted,
  }: Extract<Request, { op: "call" | "complete" }>) {
    const party = this.#options.find(to);
    if (party?.origin === undefined)
      throw new RequestError("unknown-client", `no connected client ${to}`, id);
    const command = party.commands.find(({ name }) => name === wanted);
    if (command === undefined)
      throw new RequestError(
        "unknown-command",
        `client ${to} does not offer that command`,
        id,
      );
    return { provider: { party, origin: party.origin }, command };
  }

  #complete(request: Extract<Request, { op: "complete" }>): void {
    const { id, text } = request;
    const { provider, command } = this.#offered(request);
    const parameter = command.parameters?.find(
      ({ name }) => name === request.parameter,
    );
    if (parameter?.completes !== true)
      throw new RequestError(
        "bad-request",
        "the command does not complete that parameter",
        id,
      );
    this.#options.completions.ask({
      caller: this,
      provider: provider.party,
      command: command.name,
      parameter: parameter.name,
      text,
      answer: (items) => {
        this.notify({ type: "completions", id, items });
      },
    });
  }

  async #call(request: Extract<Request, { op: "call" }>): Promise<void> {
    const { id, timeoutMs } = request;
    const { provider, command } = this.#offered(request);
    const caller: NamedParty = { party: this, origin: this.#takePart() };
    let sent = Promise.resolve();
    const callerGrant = this.#options.session.control.grantOf(this.#holder);
    const call = this.#options.calls.start(
      {
        ...(callerGrant !== undefined && { callerGrant }),
        caller,
        provider,
        command,
        arguments: request.arguments,
        ...(timeoutMs !== undefined && { timeoutMs }),
      },
      (number) => {
        sent = this.#send({ type: "called", id, call: number });
      },
    );
    if (call === undefined)
      throw new RequestError(
        "too-many-calls",
        "wait for an earlier call to end, or cancel one",
        id,
      );
    await sent;
  }

  #startHistory(request: HistoryRead): void {
    const { id } = request;
    const latest = this.#options.session.latest;
    if (request.op === "get-event" && request.seq > latest)
      throw new RequestError(
        "bad-position",
        '"seq" is past the newest event',
        id,
      );
    if (
      request.op === "history" &&
      (request.before < 1 || request.before - 1 > latest)
    )
      throw new RequestError(
        "bad-position",
        `"before" must be between 1 and ${latest + 1}`,
        id,
      );
    if (this.#readingHistory)
      throw new RequestError(
        "history-busy",
        "another history request is pending",
        id,
      );

    this.#readingHistory = true;
    void this.#sendHistory(request)
      .catch(() => undefined) // A failed write means the client left.
      .finally(() => {
        this.#readingHistory = false;
      });
  }

  async #sendHistory(request: HistoryRead): Promise<void> {
    let result: Message | undefined;
    try {
      if (request.op === "history") result = await this.#historyPage(request);
      else {
        const { id, seq } = request;
        const item = await this.#entryAt(seq);
        if (item !== undefined) result = { type: "event-result", id, item };
      }
    } catch (error) {
      if (!this.#stopping) {
        const { code, message } = storageError(error);
        await this.#send({ type: "error", id: request.id, code, message });
      }
      return;
    }
    if (result !== undefined && !this.#stopping) await this.#send(result);
  }

  async #entryAt(seq: number): Promise<HistoryItem | undefined> {
    const { session } = this.#options;
    if (seq > session.latest) return undefined;
    for await (const item of session.replay(seq - 1, seq)) {
      if (item.type === "gap")
        return { type: "gap", from: seq, to: seq, reason: item.reason };
      if (item.event.seq === seq) return item;
    }
    return { type: "gap", from: seq, to: seq, reason: "damaged" };
  }

  async #historyPage(
    request: HistoryRequest,
  ): Promise<HistoryPage | undefined> {
    const { id, before, limit } = request;
    const { session } = this.#options;
    let nextBefore = Math.max(1, before - historyPositions);
    const envelope = {
      type: "history",
      id,
      session: session.info.id,
      before,
    } as const;
    // Reserve enough space for any cursor, and include JSONL framing.
    let bytes = this.#encoder.encode(
      encodeMessage({ ...envelope, nextBefore: before, items: [] }),
    ).length;
    const retained: { item: HistoryItem; bytes: number }[] = [];
    let seen = 0;
    for await (const item of session.replay(nextBefore - 1, before - 1)) {
      if (this.#stopping) return undefined;
      if (item.type === "gap" || matchesFilter(item.event, request)) {
        // Include a separator. The first item doesn't need one.
        const itemBytes = this.#encoder.encode(JSON.stringify(item)).length + 1;
        retained.push({ item, bytes: itemBytes });
        bytes += itemBytes;
        while (
          retained.length > 1 &&
          (retained.length > limit || bytes - 1 > historyReplyBytes)
        ) {
          const dropped = retained.shift();
          if (dropped === undefined) break;
          bytes -= dropped.bytes;
          nextBefore =
            (dropped.item.type === "gap"
              ? dropped.item.to
              : dropped.item.event.seq) + 1;
        }
      }
      if (++seen % historyYieldItems === 0) await nextTurn();
    }
    return { ...envelope, nextBefore, items: retained.map(({ item }) => item) };
  }

  async #acquire(
    id: string,
    takeover: boolean,
    expectedGrant?: number,
    lease?: true,
  ): Promise<void> {
    const { connection, control, generation } = this.#options.session;
    if (connection.name !== "connected")
      throw new RequestError("not-connected", "not connected to the game", id);
    const grant = control.acquire(this.#holder, takeover, expectedGrant, lease);
    if (!grant && expectedGrant !== undefined)
      throw new RequestError(
        "grant-changed",
        "the expected grant is no longer current",
        id,
      );
    if (grant === undefined)
      throw new RequestError("control-held", "another client has control", id);
    await this.#send({
      type: "acquired",
      ...(lease && { lease }),
      id,
      grant: grant.number,
      generation,
      client: this.#takePart().number,
    });
  }

  #requireGrant(id: string, number: number): Grant {
    const { control } = this.#options.session;
    const grant = control.find(this.#holder, number);
    if (grant === undefined)
      throw new RequestError(
        "not-in-control",
        "this client does not have control under that grant",
        id,
      );
    return grant;
  }

  #requirePast(id: string, causedBy: number | undefined): void {
    if (causedBy !== undefined && causedBy > this.#options.session.latest)
      throw new RequestError(
        "bad-position",
        '"causedBy" is past the newest event',
        id,
      );
  }

  async #submit(
    id: string,
    number: number,
    send: (sender: Sender) => SendResult,
  ): Promise<void> {
    const grant = this.#requireGrant(id, number);
    let result: SendResult;
    try {
      result = send({ grant, request: id });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new RequestError("bad-request", error.message, id);
    }
    if (!result.accepted)
      throw new RequestError(result.reason, refusals[result.reason], id);
    const { seq, outcome } = result;
    const accepted = this.#send({ type: "accepted", id, seq });
    // The next request need not wait for the server to take this one.
    void outcome
      .then((settled) =>
        this.#send({ type: "settled", id, seq, outcome: settled }),
      )
      .catch(() => undefined);
    await accepted;
  }

  async #subscribe(request: Subscribe): Promise<void> {
    const { id, session: wanted, after, last, inputDrafts } = request;
    const { commands, activities } = request;
    const { session } = this.#options;
    if (this.#subscription !== undefined)
      throw new RequestError(
        "already-subscribed",
        "one subscription at a time",
        id,
      );
    const isLive = wanted === undefined || wanted === session.info.id;
    if (
      !isLive &&
      !(await session.store.has(wanted).catch((error: unknown) => {
        throw storageError(error, id);
      }))
    )
      throw new RequestError("unknown-session", `no session ${wanted}`, id);
    if (!isLive && request.ephemeral)
      throw new RequestError(
        "bad-request",
        "ephemeral is only for the running session",
        id,
      );
    if (!isLive && inputDrafts !== undefined)
      throw new RequestError(
        "bad-request",
        '"inputDrafts" is only for the running session',
        id,
      );
    if (!isLive && commands === true)
      throw new RequestError(
        "bad-request",
        '"commands" is only for the running session',
        id,
      );
    if (!isLive && activities === true)
      throw new RequestError(
        "bad-request",
        '"activities" is only for the running session',
        id,
      );
    if (!isLive && last !== undefined)
      throw new RequestError(
        "bad-request",
        `"last" is only for the running session`,
        id,
      );
    const through = session.latest;
    if (isLive && after !== undefined && after > through)
      throw new RequestError(
        "bad-position",
        `"after" is past the newest event, ${through}`,
        id,
      );
    const subscription: Subscription = {
      cancelled: false,
      wake: Promise.withResolvers<undefined>(),
      done: Promise.resolve(),
      ...(inputDrafts !== undefined && { inputDrafts }),
      drafts: new Map(),
      suggestions: [],
      offersAreNew: commands === true,
      watchesCommands: commands === true,
      ...(activities === true && { activities: "new" }),
    };
    this.#subscription = subscription;
    if (inputDrafts !== undefined)
      for (const snapshot of this.#options.drafts()) this.queueDraft(snapshot);
    void this.#send({
      type: "subscribed",
      id,
      session: wanted ?? session.info.id,
      through: isLive ? through : null,
    }).catch(() => undefined);
    const work = isLive
      ? this.#follow(subscription, request, through)
      : this.#replayStored(subscription, request, wanted);
    subscription.done = work
      .catch(async (error: unknown) => {
        if (subscription.cancelled) return;
        const { code, message } = storageError(error);
        await this.#send({ type: "error", id, code, message });
      })
      // A failed write means that the client has left, which ends its reads.
      .catch(() => undefined)
      .finally(() => {
        if (this.#subscription === subscription) {
          this.#subscription = undefined;
          this.#withdrawDraft();
        }
      });
  }

  async #unsubscribe(): Promise<boolean> {
    const subscription = this.#subscription;
    if (subscription === undefined) return false;
    subscription.cancelled = true;
    this.#withdrawDraft();
    subscription.wake.resolve(undefined);
    await subscription.done;
    return true;
  }

  async #follow(
    subscription: Subscription,
    request: Subscribe,
    through: number,
  ): Promise<void> {
    const { kinds, after, last } = request;
    const { session } = this.#options;
    const isCancelled = () => subscription.cancelled;
    const wantsLines = kinds === undefined || kinds.has("line");
    let next =
      last === undefined
        ? (after ?? through)
        : await this.#before(subscription, last, request, through);
    if (isCancelled()) return;
    let isLive = false;
    const flush = async (text: string) => {
      await this.#write(text);
      if (
        isLive &&
        request.ephemeral &&
        (kinds === undefined || kinds.has("message"))
      )
        subscription.ephemeral = request;
    };
    let revision = 0;
    let recording: RecordingHealth | undefined;
    for (;;) {
      let batch = "";
      let seen = 0;
      const goLive = () => {
        if (isLive || next < through) return;
        isLive = true;
        batch += encodeMessage({ type: "live" });
      };
      goLive();
      if (next < session.latest)
        for await (const item of session.replay(next)) {
          const replay = !isLive;
          if (item.type === "gap") batch += encodeMessage(item);
          else if (
            this.#follows(item.event, request) ||
            (subscription.activities === "sent" &&
              item.event.kind.startsWith("activity"))
          )
            batch += encodeMessage({ ...item, replay });
          next = item.type === "gap" ? item.to : item.event.seq;
          goLive();
          if (batch.length < batchLength && ++seen < batchEvents) continue;
          if (batch === "") await nextTurn();
          else await flush(batch);
          batch = "";
          seen = 0;
          if (isCancelled()) return;
        }
      // From here to the write nothing else can run, so what is sent agrees
      // with the events before it, and no change can slip by unnoticed.
      const isCurrent = next === session.latest;
      const { changed, tail } = session;
      const awake = subscription.wake.promise;
      if (isCurrent) {
        if (tail !== undefined && tail.revision !== revision && wantsLines) {
          revision = tail.revision;
          batch += encodeMessage({ type: "tail", tail });
        }
        if (session.recording !== recording) {
          recording = session.recording;
          batch += encodeMessage({ type: "recording", recording });
        }
      }
      if (isCurrent && subscription.inputDrafts !== undefined) {
        for (const { clear, latest } of subscription.drafts.values()) {
          if (clear !== undefined) batch += encodeMessage(clear);
          if (latest !== undefined && !session.serverEchoes)
            batch += encodeMessage(latest);
        }
        subscription.drafts.clear();
        if (!session.serverEchoes)
          for (const suggestion of subscription.suggestions)
            batch += encodeMessage(suggestion);
        subscription.suggestions.length = 0;
      }
      if (isCurrent && subscription.offersAreNew) {
        subscription.offersAreNew = false;
        const clients = this.#options.offers();
        batch += encodeMessage({ type: "commands", clients });
      }
      if (isCurrent && subscription.activities === "new") {
        subscription.activities = "sent";
        const activities = this.#options.activities.list();
        batch += encodeMessage({ type: "activities", activities });
      }
      if (batch !== "") await flush(batch);
      if (isCancelled()) return;
      if (!isCurrent) continue;
      if (this.#stopping) return;
      await Promise.race([changed, awake]);
      if (isCancelled()) return;
    }
  }

  /** Routing applies to both new events and catch-up on the current session. */
  #follows(event: SessionEvent, filter: EventFilter): boolean {
    if (!matchesFilter(event, filter)) return false;
    if (event.kind !== "message") return true;
    return event.to === "broadcast"
      ? event.client.number !== this.#number
      : event.to === this.#number;
  }

  /**
   * The position before the last events of some kinds. Others can be far more
   * common, so look further and further back until there are enough.
   */
  async #before(
    subscription: Subscription,
    last: number,
    filter: EventFilter,
    through: number,
  ): Promise<number> {
    if (last === 0) return through;
    for (let reach = last; ; reach *= 4) {
      const from = Math.max(0, through - reach);
      const found: number[] = [];
      let seen = 0;
      for await (const item of this.#options.session.replay(from, through)) {
        if (item.type === "event" && this.#follows(item.event, filter))
          found.push(item.event.seq);
        if (++seen % batchEvents === 0) await nextTurn();
        if (subscription.cancelled) return through;
      }
      const first = found.at(-last);
      if (first !== undefined) return first - 1;
      if (from === 0) return 0;
    }
  }

  async #replayStored(
    subscription: Subscription,
    request: Subscribe,
    wanted: string,
  ): Promise<void> {
    let batch = "";
    let seen = 0;
    for await (const item of this.#options.session.store.read(
      wanted,
      request.after ?? 0,
    )) {
      if (item.type === "gap") batch += encodeMessage(item);
      else if (matchesFilter(item.event, request))
        batch += encodeMessage({ ...item, replay: true });
      if (batch.length < batchLength && ++seen < batchEvents) continue;
      if (batch === "") await nextTurn();
      else await this.#write(batch);
      batch = "";
      seen = 0;
      if (subscription.cancelled || this.#stopping) return;
    }
    // The client may subscribe again as soon as it reads this.
    this.#subscription = undefined;
    await this.#write(batch + encodeMessage({ type: "end" }));
  }
}

function storageError(error: unknown, id?: string): RequestError {
  const message = error instanceof Error ? error.message : String(error);
  return new RequestError("storage-failed", message, id);
}
