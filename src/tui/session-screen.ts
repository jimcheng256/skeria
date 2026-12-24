/* Plays a running session: its output, a line about it, and a composer. */
import type { Screen } from "./screen.ts";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import { CommandQueue, type Command } from "../cli/command-queue.ts";
import { hidesInput } from "../cli/hidden-input.ts";
import type { KernelClient } from "../cli/kernel-client.ts";
import {
  readableKinds,
  Renderer,
  styled,
  takeoverNotice,
} from "../cli/render.ts";
import { hasCode, messageOf } from "../runtime/errors.ts";
import { Cancelled } from "../runtime/launch.ts";
import type { CompletionItem } from "../service/commands.ts";
import type { ClientOrigin } from "../session/event.ts";
import {
  isDraftText,
  lentFloor,
  type DraftContent,
  type InputSuggestion,
  type Message,
  type Status,
} from "../service/messages.ts";
import {
  HistoryBackfill,
  HistoryBackfillMode,
  maximumScrollbackEvents,
  trimScrollback,
} from "./history-backfill.ts";
import { findRunning, reconnect, type Running } from "../cli/reconnect.ts";
import { ActivityBoard } from "./activity-board.ts";
import { Secret } from "./secret.ts";
import {
  escapeSlash,
  isSlashCommand,
  SlashCommands,
  unescapeSlash,
  type BuiltIn,
  type Complete,
  type SlashAction,
  type Stoppable,
} from "./slash-commands.ts";
import { bold, dim } from "./styles.ts";
import type { Entry } from "./virtual-list.ts";

const draftInterval = 250;
/** How long an activity may go on after it was asked to stop. */
const stopPatience = 5_000;

/**
 * What a session shows, and two that it does not: the size the game is told,
 * and who has control.
 */
const shownKinds = [...readableKinds, "window", "control"] as const;

/** How to reach sessions by name. */
export interface SessionLinks {
  /** Start a new session. Rejects with Cancelled, or with why it failed. */
  readonly start: (
    name: string,
    host: string,
    port: number,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Connect to a session, or return undefined if none listens. */
  readonly connect: (name: string) => Promise<KernelClient | undefined>;
  /**
   * The game of this name in the configuration file, read again each time, or
   * undefined if there is none. Rejects if the file has a problem.
   */
  readonly game: (
    name: string,
  ) => Promise<{ readonly host: string; readonly port: number } | undefined>;
}

export interface SessionScreenOptions {
  readonly screen: Screen;
  /** The session to show, or none if the screen starts one. */
  readonly client?: KernelClient;
  readonly links: SessionLinks;
  readonly color: boolean;
  /** Take control from another client. */
  readonly takeover: boolean;
  /** How many events back to begin. */
  readonly last: number;
}

/**
 * Start a game that is not running, and show it. Ctrl-C cancels and leaves. If
 * it fails, Ctrl-R tries again. Returns when the player leaves.
 */
export async function startSession(
  options: Omit<SessionScreenOptions, "client"> & {
    readonly name: string;
    readonly host: string;
    readonly port: number;
  },
): Promise<void> {
  const { screen, name, host, port } = options;
  const session = new SessionScreen(name, options);
  try {
    session.startFirst(host, port);
    await session.run();
  } catch (error) {
    screen.close();
    await screen.closed;
    throw error;
  } finally {
    session.dispose();
  }
}

/** Returns when the player leaves, which closes the screen. The session goes on. */
export async function showSession(
  options: SessionScreenOptions & { readonly client: KernelClient },
): Promise<void> {
  const { screen, client, takeover } = options;
  let session: SessionScreen | undefined;
  try {
    const hello = await client.expect("hello");
    session = new SessionScreen(hello.name, options);
    await session.begin(client, hello.session, takeover);
    await session.run();
  } catch (error) {
    // The terminal must be as before when somebody prints this.
    screen.close();
    await screen.closed;
    throw error;
  } finally {
    client.close();
    session?.dispose();
  }
}

/** Where the session shown stands. */
type State =
  | { readonly name: "playing" }
  /** The session has ended, and why, if that is known. */
  | { readonly name: "ended"; readonly reason: string }
  /** The socket closed without `bye`, so the session may still be running. */
  | { readonly name: "lost" }
  | { readonly name: "rejoining"; readonly stopping: AbortController }
  | { readonly name: "reconnecting"; readonly stopping: AbortController }
  | { readonly name: "failed"; readonly reason: string };

const nameOf = ({ name, number }: ClientOrigin) => name ?? `client ${number}`;

/** Groups of three digits, because txiki.js has no Intl. */
const grouped = (count: number) =>
  String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** The divider before a new session. */
export function divider(color: boolean, now = new Date()): Entry {
  const time = `${twoDigits(now.getHours())}:${twoDigits(now.getMinutes())}`;
  return color
    ? { text: ` new session · ${time} `, banner: "shade" }
    : { text: `── new session · ${time} `, banner: "rule" };
}

// Separate builds can select a mode for measurement. Normal builds use Off.
declare const BUILD_HISTORY_BACKFILL: HistoryBackfillMode | undefined;
const historyBackfillMode =
  typeof BUILD_HISTORY_BACKFILL === "undefined"
    ? HistoryBackfillMode.Off
    : BUILD_HISTORY_BACKFILL;

class SessionScreen {
  readonly #name: string;
  readonly #options: SessionScreenOptions;
  readonly #screen: Screen;
  readonly #secret: Secret;
  readonly #renderer: Renderer;
  /** Each of these belongs to the session shown, and is replaced with it. */
  #client: KernelClient | undefined;
  #id = "";
  #host = "";
  #port = 0;
  #commands: CommandQueue;
  #history: HistoryBackfill | undefined;
  #state: State = { name: "playing" };
  /** The newest event shown, live or replayed, so that rejoining goes on from it. */
  #latest = 0;
  /**
   * While catching up after a rejoin: whether every event missed will arrive,
   * so that commands on their way can be settled.
   */
  #catchingUp: boolean | undefined;
  #isHidden = false;
  #notice = "";
  #tailText = "";
  #suggestion: InputSuggestion | undefined;
  #shareDrafts = false;
  #draftLive = false;
  #draftRevision = 0;
  #draftInFlight = false;
  #draftTimer: ReturnType<typeof setTimeout> | undefined;
  #pendingDraft: DraftContent | undefined;
  #pendingWithdrawal: DraftContent | undefined;
  #applyingSuggestion: string | undefined;
  /** Commands that were not sent, to be put back into the composer. */
  #returned: string[] = [];
  readonly #slash = new SlashCommands((question, signal) =>
    this.#complete(question, signal),
  );
  /** Questions about arguments that have no answer yet, by request ID. */
  readonly #questions = new Map<
    string,
    (items: readonly CompletionItem[]) => void
  >();
  #questionCount = 0;
  /**
   * Slash commands of other clients that have not ended, as they were typed,
   * by the ID of the request.
   */
  readonly #calls = new Map<
    string,
    { text: string; to: number; call?: number }
  >();
  /** The numbers of all calls from here in this session. */
  readonly #ownCalls = new Set<number>();
  /**
   * The client that was called and took control to do its work. Once it gives
   * control up, this takes it back.
   */
  #borrower: ClientOrigin | undefined;
  #callCount = 0;
  readonly #board: ActivityBoard;
  /** For the activities that were asked to stop here. */
  readonly #stopTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Whether the client in control may lend its size, so this one does. */
  #follows = false;
  /** The width the game was told last, as far as this screen knows. */
  #gameColumns: number | undefined;
  /** The width this screen lent last, if it has lent one. */
  #lentColumns: number | undefined;

  constructor(name: string, options: SessionScreenOptions) {
    this.#name = name;
    this.#options = options;
    this.#renderer = new Renderer({
      unfinished: false,
      color: options.color,
      plainUnderlines: true,
    });
    this.#screen = options.screen;
    this.#board = new ActivityBoard(options.color);
    this.#slash.running = () => this.#stoppable();
    this.#screen.pinned = (width, rows) => this.#board.draw(width, rows);
    this.#commands = this.#newCommands();
    if (historyBackfillMode === HistoryBackfillMode.AtTop)
      this.#screen.list.onViewportSettled = () => {
        this.#history?.viewportSettled();
      };
    this.#screen.closing.addEventListener(
      "abort",
      () => {
        this.dispose();
      },
      { once: true },
    );
    this.#screen.status = () => this.#describe();
    this.#screen.resized = () => {
      // A socket that breaks is noticed by reading it.
      if (this.#client !== undefined) this.#lend().catch(() => undefined);
      this.#screen.draw();
    };
    this.#screen.compose(this.#screen.editor);
    this.#secret = new Secret(() => {
      this.#screen.draw();
    });
    this.#listenToKeys();
  }

  /** The client of the session shown, which changes on a rejoin. */
  get #current(): KernelClient {
    const client = this.#client ?? this.#options.client;
    // Nothing asks before there is a session.
    if (client === undefined) throw new Error("there is no session yet");
    return client;
  }

  /** Start the game, which is not running yet, as Ctrl-R would. */
  startFirst(host: string, port: number): void {
    this.#host = host;
    this.#port = port;
    this.#state = { name: "ended", reason: "" };
    this.#again(false);
  }

  #newCommands(): CommandQueue {
    return new CommandQueue({
      request: (op, fields) => this.#current.request(op, fields),
      refused: (command, reason) => {
        this.#refused(command, reason);
      },
      idle: () => {
        this.#giveBack();
      },
      // Reading ends as well, and says so.
      failed: () => undefined,
    });
  }

  #newHistory(id: string): HistoryBackfill {
    const history = new HistoryBackfill({
      session: id,
      list: this.#screen.list,
      mode: historyBackfillMode,
      // At or above the start of this session, after any earlier ones.
      atTop: () => {
        const { scroll, list } = this.#screen;
        return (
          scroll.viewportHeight > 0 &&
          !scroll.isFollowingEnd &&
          list.isAtOrAboveSection
        );
      },
      request: (page) =>
        this.#current.request("history", { ...page, kinds: readableKinds }),
      render: (item) =>
        this.#entry(item.type === "event" ? { ...item, replay: true } : item),
      draw: () => {
        this.#screen.draw();
      },
    });
    if (this.#screen.closing.aborted) history.close();
    return history;
  }

  /**
   * Show a session from now on: the first one, or a new one after the last
   * ended. Rejects if it cannot be asked, and then nothing has changed.
   */
  async begin(
    client: KernelClient,
    id: string,
    takeover: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    await client.identify("ske play");
    await client.request("status");
    const { status } = await client.expect("status");
    if (signal?.aborted) throw new Cancelled();
    const previous = this.#client;
    this.#client = client;
    if (previous !== undefined) {
      if (previous !== this.#options.client) previous.close();
      // Nothing of the last session is unfinished any more.
      this.#tailText = "";
      this.#screen.list.setUnfinished();
      this.#screen.list.add(divider(this.#options.color));
      this.#screen.list.startSection();
      // What was on its way after a lost socket was for the last session.
      this.#commands.ended();
      this.#commands = this.#newCommands();
      this.#latest = 0;
      this.#catchingUp = undefined;
    }
    this.#forgetCalls();
    this.#id = id;
    this.#host = status.host;
    this.#port = status.port;
    this.#history?.close();
    this.#history = this.#newHistory(id);
    this.#state = { name: "playing" };
    this.#notice = "";
    this.#attachDrafts(status);
    this.hide(status.serverEchoes);
    this.#learnWindow(status);
    // From here on, a socket that breaks ends the session shown.
    this.#listen(client).catch((error: unknown) => {
      this.#screen.close(
        error instanceof Error ? error : new Error(messageOf(error)),
      );
    });
    await client.request("subscribe", {
      last: this.#options.last,
      kinds: shownKinds,
      inputDrafts: "edit",
      commands: true,
      activities: true,
    });
    // Lent first, so that gaining control applies it at once.
    await this.#lend();
    if (status.connection.name === "connected")
      await this.#commands.acquire(takeover);
    this.#screen.draw();
  }

  async run(): Promise<void> {
    await this.#screen.closed;
  }

  /** Stop what goes on in the background, and close the session shown. */
  dispose(): void {
    this.#resetDrafts();
    this.#stopWaiting();
    this.#history?.close();
    const { name } = this.#state;
    if (name === "reconnecting" || name === "rejoining")
      this.#state.stopping.abort();
    if (this.#client !== this.#options.client) this.#client?.close();
  }

  /** Stop or start showing what is typed. */
  hide(isHidden: boolean): void {
    if (isHidden === this.#isHidden) return;
    this.#isHidden = isHidden;
    if (isHidden) {
      this.#draftRevision++;
      this.#discardDraft();
      this.#showSuggestion();
    }
    // What is in the composer stays there until it returns.
    this.#secret.clear();
    this.#screen.compose(isHidden ? this.#secret : this.#screen.editor);
  }

  get #hasEnded(): boolean {
    return this.#state.name !== "playing";
  }

  #describe(): string {
    const { hasControl, isAcquiring } = this.#commands;
    const state = this.#state;
    const scrolled = this.#screen.scroll.isFollowingEnd
      ? []
      : ["scrolled back"];
    const notice = this.#notice === "" ? [] : [this.#notice];
    const history = this.#history?.notice ?? "";
    switch (state.name) {
      case "ended":
        return [
          this.#name,
          "session ended",
          ...(state.reason === "" ? [] : [state.reason]),
          ...notice,
          ...scrolled,
          "ctrl+r connects again",
          "ctrl+c leaves",
        ].join(" · ");
      case "lost":
        return [
          this.#name,
          "lost the session",
          ...notice,
          ...scrolled,
          "ctrl+r tries to rejoin",
          "ctrl+c leaves",
        ].join(" · ");
      case "rejoining":
        return [this.#name, "rejoining", ...scrolled, "ctrl+c cancels"].join(
          " · ",
        );
      case "reconnecting":
        return [
          this.#name,
          `connecting to ${this.#host}:${this.#port}`,
          ...scrolled,
          "ctrl+c cancels",
        ].join(" · ");
      case "failed":
        // The transcript says why, because it can be long.
        return [
          this.#name,
          "no connection",
          ...notice,
          ...scrolled,
          "ctrl+r tries again",
          "ctrl+c leaves",
        ].join(" · ");
      case "playing":
        return [
          this.#name,
          hasControl
            ? "in control"
            : isAcquiring
              ? "asking for control"
              : this.#borrower !== undefined
                ? this.#describeLoan(this.#borrower)
                : "watching, ctrl+t takes control",
          ...this.#mismatch(),
          ...scrolled,
          ...notice,
          ...(history === "" ? [] : [history]),
        ].join(" · ");
    }
  }

  #learnWindow({ window }: Status): void {
    this.#follows = window.follow;
    this.#gameColumns = window.columns;
    this.#lentColumns = undefined;
  }

  /** Under follow, lend the size of this screen, which the kernel keeps. */
  async #lend(): Promise<void> {
    if (!this.#follows) return;
    const { columns, rows } = this.#screen.tui.terminal;
    this.#lentColumns = columns;
    await this.#current.request("resize", { columns, rows });
  }

  /**
   * Say that the game is wider than this screen, so that the player knows why
   * its tables break. Not while this screen's own size is on its way to the
   * game, so that dragging the window does not make it flicker.
   */
  #mismatch(): string[] {
    const game = this.#gameColumns;
    if (game === undefined) return [];
    const { columns } = this.#screen.tui.terminal;
    const lent = this.#lentColumns;
    const isLender = lent !== undefined && this.#commands.hasControl;
    const expected = isLender ? Math.max(lentFloor.columns, lent) : game;
    return expected === game && game > columns ? [`game at ${game} cols`] : [];
  }

  #say(notice: string): void {
    this.#notice = notice;
    this.#screen.draw();
  }

  /** Read one session's messages, until it ends or another takes its place. */
  async #listen(client: KernelClient): Promise<void> {
    const isShown = () => client === this.#client;
    for (;;) {
      const message = await client.receive().catch((error: unknown) => {
        // A kernel that was killed may reset the connection.
        if (!isShown() || this.#hasEnded || hasCode(error, "ECONNRESET"))
          return undefined;
        throw error;
      });
      if (!isShown()) return;
      if (message === undefined) break;
      await this.#handle(message);
      this.#screen.draw();
    }
    if (!this.#hasEnded) this.#lose();
  }

  /** The socket closed without `bye`. The session may still be running. */
  #lose(): void {
    this.#resetDrafts();
    this.#forgetCalls();
    this.#state = { name: "lost" };
    this.#catchingUp = undefined;
    this.#history?.lost();
    this.#notice = "";
    this.#commands.lost();
    this.#again(true);
  }

  #end(reason: string): void {
    this.#resetDrafts();
    this.#forgetCalls();
    this.#state = { name: "ended", reason };
    this.#history?.close();
    this.#notice = "";
    this.#commands.ended();
    this.hide(false);
    this.#screen.draw();
  }

  /**
   * Rejoin the session shown, if it is still connected to the game. Otherwise
   * reconnect: start a new session with the same name, host and port. The
   * automatic attempt after a lost socket only ever rejoins.
   */
  #again(isAutomatic: boolean): void {
    const back = this.#state;
    const stopping = new AbortController();
    this.#state =
      back.name === "lost"
        ? { name: "rejoining", stopping }
        : { name: "reconnecting", stopping };
    this.#notice = "";
    const { links } = this.#options;
    const connect = () => links.connect(this.#name);
    // A key may stop it during any await.
    const isStopped = () => stopping.signal.aborted;
    const work = async () => {
      const running = await findRunning(connect, this.#id);
      if (isStopped()) {
        running?.client.close();
        throw new Cancelled();
      }
      if (running !== undefined) {
        try {
          await running.client.identify("ske play");
          if (isStopped()) throw new Cancelled();
          await this.#rejoin(running);
        } catch (error) {
          running.client.close();
          throw error;
        }
        return;
      }
      if (isAutomatic) throw new Cancelled();
      // An edit to the file takes effect now.
      const game = await links.game(this.#name);
      if (isStopped()) throw new Cancelled();
      if (game !== undefined) {
        this.#host = game.host;
        this.#port = game.port;
      }
      this.#state = { name: "reconnecting", stopping };
      this.#screen.draw();
      const { client, hello } = await reconnect({
        previous: this.#id,
        signal: stopping.signal,
        start: (signal) =>
          links.start(this.#name, this.#host, this.#port, signal),
        connect,
      });
      if (isStopped()) {
        client.close();
        throw new Cancelled();
      }
      try {
        // Only the first session takes control as the player asked.
        const takeover = this.#id === "" && this.#options.takeover;
        await this.begin(client, hello.session, takeover, stopping.signal);
      } catch (error) {
        client.close();
        throw error;
      }
    };
    work().catch((error: unknown) => {
      const { name } = this.#state;
      if (name !== "reconnecting" && name !== "rejoining") return;
      // Without a session yet, cancelling leaves.
      if (error instanceof Cancelled && this.#id === "") this.#screen.close();
      // The automatic attempt only ever goes back to being lost.
      else if (error instanceof Cancelled || isAutomatic) this.#state = back;
      else {
        const reason = messageOf(error);
        this.#state = { name: "failed", reason };
        this.#screen.list.add({ text: dim(`-- ${reason}`) });
      }
      this.#screen.draw();
    });
    this.#screen.draw();
  }

  /**
   * Rejoin the session shown, from the newest event shown. After a long
   * absence, only as many of the missed events as the scrollback holds.
   */
  async #rejoin({ client, hello, status }: Running): Promise<void> {
    const previous = this.#client;
    this.#client = client;
    if (previous !== this.#options.client) previous?.close();
    const { list } = this.#screen;
    // The kernel sends the unfinished line as it is now.
    this.#tailText = "";
    list.setUnfinished();
    const missed = Math.max(0, hello.latest - this.#latest);
    // One place is for the notice, so that the newest events do not evict it.
    const room = maximumScrollbackEvents - 1;
    const isComplete = missed <= room;
    list.add({
      text: dim(
        isComplete
          ? "-- rejoined"
          : `-- rejoined; ${grouped(missed - room)} earlier events not shown, ske replay has them`,
      ),
    });
    this.#catchingUp = isComplete;
    this.#state = { name: "playing" };
    this.#notice = "";
    this.#attachDrafts(status);
    this.hide(status.serverEchoes);
    this.#learnWindow(status);
    this.#listen(client).catch((error: unknown) => {
      this.#screen.close(
        error instanceof Error ? error : new Error(messageOf(error)),
      );
    });
    await client.request("subscribe", {
      ...(isComplete ? { after: this.#latest } : { last: room }),
      kinds: shownKinds,
      inputDrafts: "edit",
      commands: true,
      activities: true,
    });
    this.#history?.rejoined();
    await this.#lend();
    if (status.connection.name === "connected")
      await this.#commands.acquire(false);
    this.#screen.draw();
  }

  /** Once caught up after a rejoin, say what became of the commands. */
  async #caughtUp(isComplete: boolean): Promise<void> {
    this.#catchingUp = undefined;
    const { sent, uncertain, returned } =
      await this.#commands.rejoined(isComplete);
    // What was not sent is back in the composer, unless it was hidden.
    const parts = [
      ...(sent === 0 ? [] : [`${sent} sent`]),
      ...(uncertain === 0 ? [] : [`${uncertain} may have been sent`]),
      ...(returned === 0 ? [] : [`${returned} not sent`]),
    ];
    if (parts.length > 0)
      this.#screen.list.add({
        text: dim(
          `-- commands while the session was lost: ${parts.join(", ")}`,
        ),
      });
  }

  async #handle(message: Message): Promise<void> {
    const history = this.#history;
    if (history === undefined) return;
    history.observe(message);
    if (history.receive(message)) return;
    if (message.type === "event")
      this.#latest = Math.max(this.#latest, message.event.seq);
    else if (message.type === "gap")
      this.#latest = Math.max(this.#latest, message.to);
    const { list } = this.#screen;
    switch (message.type) {
      case "acquired":
        this.#commands.acquired(message.grant);
        this.#borrower = undefined;
        this.#say("");
        return;
      case "revoked":
        if (this.#commands.revoked(message.grant)) {
          const { reason, by } = message;
          if (by !== undefined && this.#wasCalled(by.number))
            this.#borrower = by;
          this.#say(
            reason === "takeover" && this.#borrower === undefined
              ? takeoverNotice(by)
              : "",
          );
        }
        return;
      case "settled":
        this.#commands.settled(message.id);
        return;
      case "resized":
        return;
      case "draft-shared":
        this.#draftFinished();
        return;
      case "input-suggestion":
        if (
          !this.#isHidden &&
          (message.baseRevision === undefined ||
            message.baseRevision === this.#draftRevision)
        )
          this.#showSuggestion(message);
        return;
      case "activities":
        this.#changeBoard(() => {
          this.#board.reset(message.activities);
        });
        return;
      case "activity-updated":
        return;
      case "commands":
        this.#slash.offers = message.clients;
        return;
      case "called": {
        const open = this.#calls.get(message.id);
        if (open !== undefined) open.call = message.call;
        this.#ownCalls.add(message.call);
        return;
      }
      case "call-updated":
        return;
      case "completions":
        this.#questions.get(message.id)?.(message.items);
        return;
      case "call-progress": {
        const [, open] = this.#findCall(message.call);
        // One line has room for the end of what it says.
        const last = message.text.trimEnd().split("\n").at(-1) ?? "";
        if (open !== undefined) this.#say(`${open.text}: ${last}`);
        return;
      }
      case "call-ended":
        this.#callEnded(message);
        return;
      case "error":
        await this.#failed(message);
        return;
      case "tail": {
        const text = styled(message.tail, {
          color: this.#options.color,
          plainUnderlines: true,
        });
        if (text !== this.#tailText) {
          this.#tailText = text;
          list.setUnfinished(text === "" ? undefined : { text });
          history.activity();
        }
        return;
      }
      case "event": {
        const { event, replay } = message;
        if (event.kind.startsWith("activity"))
          this.#changeBoard(() => {
            this.#board.observe(event);
          });
        // A finished line takes the place of the unfinished one.
        if (event.kind === "line") {
          this.#tailText = "";
          list.setUnfinished();
        }
        const isHidden = hidesInput(event);
        if (isHidden !== undefined) this.hide(isHidden);
        if (this.#catchingUp !== undefined) this.#commands.observe(event);
        if (event.kind === "connection" && event.state === "open" && !replay)
          await this.#commands.acquire(false);
        if (
          event.kind === "control" &&
          event.state === "released" &&
          !replay &&
          event.client?.number === this.#borrower?.number &&
          this.#borrower !== undefined
        ) {
          this.#borrower = undefined;
          await this.#commands.acquire(false);
        }
        if (event.kind === "window") this.#gameColumns = event.columns;
        break;
      }
      case "live":
        this.#draftLive = true;
        this.#scheduleDraft();
        if (this.#catchingUp !== undefined)
          await this.#caughtUp(this.#catchingUp);
        break;
      case "bye":
        this.#end("");
        break;
      default:
        break;
    }
    this.#show(message);
  }

  #show(message: Message): void {
    const entry = this.#entry(message);
    if (entry !== undefined) this.#add(entry);
  }

  #add(entry: Entry): void {
    const { list } = this.#screen;
    list.add(entry);
    trimScrollback(list, this.#history);
    this.#history?.activity();
  }

  #entry(message: Message): Entry | undefined {
    // Each is whole, so it ends with a line break. Many show nothing.
    const text = this.#renderer.render(message).replace(/\n$/, "");
    const event = message.type === "event" ? message.event : undefined;
    if (event?.kind === "line") return { text, through: event.seq };
    if (text === "") return undefined;
    const through =
      event?.seq ?? (message.type === "gap" ? message.to : undefined);
    return {
      text: event?.kind === "input" ? bold(text) : dim(text),
      ...(through !== undefined && { through }),
    };
  }

  /** Say something in the transcript that is not from the game. */
  #tell(text: string): void {
    for (const [index, line] of text.split("\n").entries())
      this.#add({ text: dim(`${index === 0 ? "--" : "  "} ${line}`) });
  }

  #findCall(call: number) {
    return [...this.#calls].find(([, open]) => open.call === call) ?? [];
  }

  #callEnded(message: Extract<Message, { type: "call-ended" }>): void {
    const [id, open] = this.#findCall(message.call);
    if (id === undefined || open === undefined) return;
    this.#calls.delete(id);
    // It may be about the progress of this one.
    this.#say("");
    const said = message.text === undefined ? "" : message.text.trimEnd();
    const what = {
      done: said === "" ? "done" : said,
      failed: said === "" ? "failed" : `failed: ${said}`,
      cancelled: "cancelled",
      "timed-out": "no answer in time",
      "provider-left": "the client that offered it has left",
    }[message.outcome];
    this.#tell(`${open.text}: ${what}`);
  }

  /** The kernel ends the calls of a client that is gone. */
  #forgetCalls(): void {
    for (const { text } of this.#calls.values())
      this.#tell(`${text}: no answer before the session was gone`);
    this.#calls.clear();
    this.#ownCalls.clear();
    this.#borrower = undefined;
    for (const answer of [...this.#questions.values()]) answer([]);
    this.#slash.offers = [];
    this.#stopWaiting();
    this.#board.reset();
  }

  /** Every question ends: the kernel answers each, even if nobody else does. */
  #complete(...[question, signal]: Parameters<Complete>): ReturnType<Complete> {
    if (this.#hasEnded) return Promise.resolve([]);
    const id = `complete-${++this.#questionCount}`;
    const { promise, resolve } =
      Promise.withResolvers<readonly CompletionItem[]>();
    const giveUp = () => {
      answer([]);
    };
    const answer = (items: readonly CompletionItem[]) => {
      this.#questions.delete(id);
      signal.removeEventListener("abort", giveUp);
      resolve(items);
    };
    this.#questions.set(id, answer);
    // More was typed, and the next question waits for this one.
    signal.addEventListener("abort", giveUp, { once: true });
    void this.#current
      .request("complete", { id, ...question })
      .catch(() => undefined);
    return promise;
  }

  #runSlash(text: string): void {
    const { editor, scroll } = this.#screen;
    const action = this.#slash.read(text);
    const refuse = (notice: string, kept = text) => {
      editor.setText(kept);
      this.#say(notice);
    };
    if (action.type === "problem") {
      refuse(action.notice, action.text);
      return;
    }
    if (action.type === "call" && this.#hasEnded) {
      refuse("nothing was called: there is no session");
      return;
    }
    editor.addToHistory(text);
    scroll.scrollToEnd();
    this.#say("");
    if (action.type === "call") this.#call(text, action);
    else if (action.type === "stop") this.#stop(action.what);
    else this.#runBuiltIn(action.name);
  }

  #call(
    text: string,
    { to, command, arguments: values }: Extract<SlashAction, { type: "call" }>,
  ): void {
    const id = `call-${++this.#callCount}`;
    this.#calls.set(id, { text, to });
    const fields = { id, to, command, arguments: values };
    // The reader handles a failed socket.
    void this.#current.request("call", fields).catch(() => undefined);
  }

  /** Rows that come or go move the output, which ends a selection in it. */
  #changeBoard(change: () => void): void {
    const { columns, rows } = this.#screen.tui.terminal;
    const height = () => this.#board.draw(columns, rows).length;
    const before = height();
    change();
    if (height() !== before) this.#screen.tui.resetTextSelection();
  }

  /** What a client does for a call from here. */
  #workOf(client: number) {
    return this.#board.running.find(
      (one) =>
        one.client.number === client &&
        one.causedBy !== undefined &&
        this.#ownCalls.has(one.causedBy),
    );
  }

  #describeLoan(borrower: ClientOrigin): string {
    const name = nameOf(borrower);
    const work = this.#workOf(borrower.number);
    if (work?.stopping === true)
      return `${name} is stopping, ctrl+t takes control now`;
    const effect = work === undefined ? "takes control" : "stops it";
    return `${name} has control for now, ctrl+t ${effect}`;
  }

  #wasCalled(client: number): boolean {
    return (
      [...this.#calls.values()].some(({ to }) => to === client) ||
      this.#workOf(client) !== undefined
    );
  }

  /** An activity stands for the call that it came from. */
  #stoppable(): Stoppable[] {
    const { running } = this.#board;
    const causes = new Set(running.map(({ causedBy }) => causedBy));
    return [
      ...[...this.#calls.values()].flatMap(({ text, call }) =>
        call === undefined || causes.has(call)
          ? []
          : [{ kind: "call" as const, number: call, title: text }],
      ),
      ...running.map(({ activity, status }) => ({
        kind: "activity" as const,
        number: activity,
        title: status.title,
      })),
    ];
  }

  #stop({ kind, number, title }: Stoppable): void {
    // The reader handles a failed socket.
    const ask = (op: string, fields: object) => {
      void this.#current.request(op, fields).catch(() => undefined);
    };
    if (kind === "call") {
      ask("cancel", { call: number });
      return;
    }
    ask("stop-activity", { activity: number });
    // Its client decides how it stops, or may be stuck.
    const timer = setTimeout(() => {
      this.#stopTimers.delete(timer);
      if (!this.#board.running.some(({ activity }) => activity === number))
        return;
      const advice = this.#commands.hasControl
        ? "but only you can send"
        : "ctrl+t keeps it from sending";
      this.#say(`${title} has not stopped yet, ${advice}`);
    }, stopPatience);
    this.#stopTimers.add(timer);
  }

  #stopWaiting(): void {
    for (const timer of this.#stopTimers) clearTimeout(timer);
    this.#stopTimers.clear();
  }

  #runBuiltIn(name: Exclude<BuiltIn, "stop">): void {
    switch (name) {
      case "help": {
        const all = this.#slash.list().map(({ name, hint, description }) => ({
          usage: hint === "" ? name : `${name} ${hint}`,
          description,
        }));
        const width = Math.max(...all.map(({ usage }) => usage.length));
        const lines = all.map(
          ({ usage, description }) => `${usage.padEnd(width)}  ${description}`,
        );
        this.#tell(["commands:", ...lines].join("\n"));
        break;
      }
      case "control":
        if (this.#hasEnded) this.#say("there is no session to control");
        else this.#changeControl();
        break;
      case "reconnect":
        if (["ended", "failed", "lost"].includes(this.#state.name))
          this.#again(false);
        else this.#say("nothing to reconnect: the session is not over");
        break;
      case "quit":
        this.#screen.close();
    }
  }

  async #failed(error: Extract<Message, { type: "error" }>): Promise<void> {
    if (error.id === "input-draft") {
      this.#draftFinished();
      if (error.code !== "input-hidden") this.#say(error.message);
    } else if (error.id === "acquire") {
      this.#commands.acquired();
      this.#say(error.message);
    } else if (error.id === "release") {
      // Another client had taken it already.
    } else if (error.id?.startsWith("complete-") === true) {
      // Its client has just left, or this was given up.
      this.#questions.get(error.id)?.([]);
    } else if (error.id === "cancel" || error.id === "stop-activity") {
      // It has just ended.
    } else if (error.id !== undefined && this.#calls.has(error.id)) {
      const { text } = this.#calls.get(error.id) ?? {};
      this.#calls.delete(error.id);
      this.#tell(`${text}: not called: ${error.message}`);
    } else if (!(await this.#commands.rejected(error)))
      throw new Error(error.message);
  }

  #refused({ text, isHidden }: Command, reason: string): void {
    if (isHidden !== true) this.#returned.push(text);
    this.#say(`not sent: ${reason}`);
  }

  /** Put what was not sent before what has been typed since. */
  #giveBack(): void {
    if (this.#returned.length === 0) return;
    const { editor } = this.#screen;
    const draft = editor.getText();
    const parts = draft === "" ? this.#returned : [...this.#returned, draft];
    this.#returned = [];
    editor.setText(escapeSlash(parts.join("\n")));
    this.#screen.draw();
  }

  #send(lines: readonly string[], isHidden: boolean): void {
    this.#screen.scroll.scrollToEnd();
    this.#say("");
    for (const text of lines) this.#commands.add({ text, isHidden });
  }

  #attachDrafts(status: Status): void {
    this.#resetDrafts();
    this.#draftRevision = 0;
    // This connection has identified but has yet to subscribe as an editor.
    this.#shareDrafts = status.connected.some(
      ({ inputDrafts }) => inputDrafts !== undefined,
    );
  }

  #resetDrafts(): void {
    this.#draftLive = false;
    this.#shareDrafts = false;
    this.#draftInFlight = false;
    this.#discardDraft();
    this.#showSuggestion();
  }

  #discardDraft(): void {
    clearTimeout(this.#draftTimer);
    this.#draftTimer = undefined;
    this.#pendingDraft = undefined;
    this.#pendingWithdrawal = undefined;
  }

  #showSuggestion(suggestion?: InputSuggestion): void {
    this.#suggestion = suggestion;
    this.#screen.editor.suggestion = suggestion?.text;
  }

  #draftChanged(): void {
    this.#showSuggestion();
    const revision = ++this.#draftRevision;
    if (!this.#shareDrafts || this.#isHidden || this.#hasEnded) return;
    const text = this.#screen.editor.getExpandedText();
    const appliedSuggestion = this.#applyingSuggestion;
    const visible =
      isDraftText(text) && (text !== "" || appliedSuggestion !== undefined);
    if (!visible) {
      this.#pendingDraft = undefined;
      this.#pendingWithdrawal = { revision, text: null };
      clearTimeout(this.#draftTimer);
      this.#draftTimer = undefined;
      this.#flushDraft();
    } else {
      this.#pendingDraft = {
        revision,
        text,
        ...(appliedSuggestion !== undefined && { appliedSuggestion }),
      };
      this.#scheduleDraft();
    }
  }

  #scheduleDraft(): void {
    if (
      !this.#draftLive ||
      this.#draftInFlight ||
      this.#draftTimer !== undefined
    )
      return;
    if (this.#pendingWithdrawal !== undefined) {
      this.#flushDraft();
      return;
    }
    if (this.#pendingDraft === undefined) return;
    this.#draftTimer = setTimeout(() => {
      this.#draftTimer = undefined;
      this.#flushDraft();
    }, draftInterval);
  }

  #flushDraft(): void {
    const draft = this.#pendingWithdrawal ?? this.#pendingDraft;
    if (!this.#draftLive || this.#draftInFlight || draft === undefined) return;
    const client = this.#current;
    if (this.#pendingWithdrawal !== undefined)
      this.#pendingWithdrawal = undefined;
    else this.#pendingDraft = undefined;
    this.#draftInFlight = true;
    // The reader handles a failed socket. Acknowledgements pace publication.
    void client.request("input-draft", draft).catch(() => undefined);
  }

  #draftFinished(): void {
    this.#draftInFlight = false;
    this.#scheduleDraft();
  }

  #acceptSuggestion(): boolean {
    const suggestion = this.#suggestion;
    if (suggestion === undefined || this.#isHidden || this.#hasEnded)
      return false;
    const revision = this.#draftRevision;
    this.#applyingSuggestion = suggestion.suggestion;
    try {
      this.#screen.editor.setText(suggestion.text);
      if (this.#draftRevision === revision) this.#draftChanged();
    } finally {
      this.#applyingSuggestion = undefined;
    }
    return true;
  }

  #listenToKeys(): void {
    const { editor, tui } = this.#screen;
    const changed = editor.onChange;
    editor.onChange = (text) => {
      changed?.(text);
      this.#draftChanged();
    };
    editor.onSubmit = (text) => {
      if (isSlashCommand(text)) {
        this.#runSlash(text);
        return;
      }
      if (text !== "") editor.addToHistory(text);
      this.#send(unescapeSlash(text).split("\n"), false);
    };
    editor.setAutocompleteProvider(this.#slash);
    editor.setAutocompleteMaxVisible(8);
    this.#secret.onSubmit = (text) => {
      this.#send([text], true);
    };
    tui.addInputListener((key) => {
      this.#history?.activity();
      return this.#pressed(key) ? { consume: true } : undefined;
    });
  }

  /** Returns false if the key is for the composer. */
  #pressed(key: string): boolean {
    const { editor } = this.#screen;
    const { hasControl, isAcquiring } = this.#commands;
    const isEmpty = this.#isHidden
      ? this.#secret.isEmpty
      : editor.getText() === "";
    const { name } = this.#state;
    if (
      matchesKey(key, "ctrl+c") &&
      (this.#state.name === "reconnecting" || this.#state.name === "rejoining")
    )
      this.#state.stopping.abort();
    else if (matchesKey(key, "ctrl+c")) {
      if (isEmpty) this.#screen.close();
      else if (this.#isHidden) this.#secret.clear();
      else editor.setText("");
    } else if (matchesKey(key, "ctrl+d") && isEmpty) this.#screen.close();
    else if (matchesKey(key, "ctrl+y") || (isEmpty && matchesKey(key, "tab"))) {
      if (!this.#acceptSuggestion()) return false;
    } else if (matchesKey(key, "ctrl+t")) this.#changeControl();
    else if (matchesKey(key, "ctrl+shift+o")) this.#history?.load();
    else if (
      matchesKey(key, "ctrl+r") &&
      (name === "ended" || name === "failed" || name === "lost")
    )
      this.#again(false);
    else if (
      matchesKey(key, "enter") &&
      // Those need no control, and some of them no session.
      (this.#isHidden || !isSlashCommand(editor.getText().trim())) &&
      (this.#hasEnded || (!hasControl && !isAcquiring))
    )
      // Keep what was typed.
      this.#say(
        name === "playing"
          ? this.#borrower === undefined
            ? "nothing was sent: ctrl+t takes control first"
            : "nothing was sent"
          : name === "reconnecting" || name === "rejoining"
            ? "nothing was sent"
            : name === "lost"
              ? "nothing was sent: ctrl+r tries to rejoin"
              : "nothing was sent: ctrl+r connects again",
      );
    else {
      const text = editor.getText();
      // For a name, Pi TUI runs the choice by itself.
      if (
        matchesKey(key, "enter") &&
        editor.isShowingAutocomplete() &&
        /^\/\S*\s/.test(text)
      ) {
        const choice = this.#slash.choiceFor(text);
        // Tab only inserts it. Setting the text closes the menu.
        if (choice === "run") editor.handleInput("\t");
        else if (choice === "ignore") editor.setText(text);
      }
      return false;
    }
    this.#screen.draw();
    return true;
  }

  #changeControl(): void {
    const { hasControl, isAcquiring } = this.#commands;
    if (this.#hasEnded || isAcquiring) return;
    const work = this.#borrower && this.#workOf(this.#borrower.number);
    // It may have to clean up, for which it needs control. Asking again does
    // not wait for that.
    if (work !== undefined && work.stopping !== true) {
      const { activity: number, status } = work;
      this.#stop({ kind: "activity", number, title: status.title });
      return;
    }
    const change = hasControl
      ? this.#commands.release()
      : this.#commands.acquire(true);
    // If the kernel is gone, reading ends as well, and says so.
    change.catch(() => undefined);
  }
}
