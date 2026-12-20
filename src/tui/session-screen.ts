/* Plays a running session: its output, a line about it, and a composer. */
import type { Screen } from "./screen.ts";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import { CommandQueue, type Command } from "../cli/command-queue.ts";
import { hidesInput } from "../cli/hidden-input.ts";
import type { KernelClient } from "../cli/kernel-client.ts";
import { readableKinds, Renderer, styled } from "../cli/render.ts";
import { hasCode, messageOf } from "../runtime/errors.ts";
import { Cancelled } from "../runtime/launch.ts";
import type { Message } from "../service/messages.ts";
import {
  HistoryBackfill,
  HistoryBackfillMode,
  trimScrollback,
} from "./history-backfill.ts";
import { reconnect } from "./reconnect.ts";
import { Secret } from "./secret.ts";
import { dim } from "./styles.ts";
import type { Entry } from "./virtual-list.ts";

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
}

export interface SessionScreenOptions {
  readonly screen: Screen;
  readonly client: KernelClient;
  readonly links: SessionLinks;
  readonly color: boolean;
  /** Take control from another client. */
  readonly takeover: boolean;
  /** How many events back to begin. */
  readonly last: number;
}

/** Returns when the player leaves, which closes the screen. The session goes on. */
export async function showSession(
  options: SessionScreenOptions,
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
  | { readonly name: "reconnecting"; readonly stopping: AbortController }
  | { readonly name: "failed"; readonly reason: string };

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** The divider before a new session. */
export function divider(color: boolean, now = new Date()): Entry {
  const time = `${twoDigits(now.getHours())}:${twoDigits(now.getMinutes())}`;
  return color
    ? { text: ` new session · ${time} `, banner: "shade" }
    : { text: `── new session · ${time} `, banner: "rule" };
}

const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;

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
  #isHidden = false;
  #notice = "";
  #tailText = "";
  /** Commands that were not sent, to be put back into the composer. */
  #returned: string[] = [];

  constructor(name: string, options: SessionScreenOptions) {
    this.#name = name;
    this.#options = options;
    this.#renderer = new Renderer({
      unfinished: false,
      color: options.color,
      plainUnderlines: true,
    });
    this.#screen = options.screen;
    this.#commands = this.#newCommands(options.client);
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
    this.#screen.compose(this.#screen.editor);
    this.#secret = new Secret(() => {
      this.#screen.draw();
    });
    this.#listenToKeys();
  }

  #newCommands(client: KernelClient): CommandQueue {
    return new CommandQueue({
      request: (op, fields) => client.request(op, fields),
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

  #newHistory(client: KernelClient, id: string): HistoryBackfill {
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
        client.request("history", { ...page, kinds: readableKinds }),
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
  ): Promise<void> {
    await client.request("status");
    const { status } = await client.expect("status");
    const previous = this.#client;
    this.#client = client;
    if (previous !== undefined) {
      if (previous !== this.#options.client) previous.close();
      // Nothing of the last session is unfinished any more.
      this.#tailText = "";
      this.#screen.list.setUnfinished();
      this.#screen.list.add(divider(this.#options.color));
      this.#screen.list.startSection();
      this.#commands = this.#newCommands(client);
    }
    this.#id = id;
    this.#host = status.host;
    this.#port = status.port;
    this.#history?.close();
    this.#history = this.#newHistory(client, id);
    this.#state = { name: "playing" };
    this.#notice = "";
    this.hide(status.serverEchoes);
    // From here on, a socket that breaks ends the session shown.
    this.#listen(client).catch((error: unknown) => {
      this.#screen.close(
        error instanceof Error ? error : new Error(messageOf(error)),
      );
    });
    await client.request("subscribe", {
      last: this.#options.last,
      kinds: readableKinds,
    });
    if (status.connection.name === "connected")
      await this.#commands.acquire(takeover);
    this.#screen.draw();
  }

  async run(): Promise<void> {
    await this.#screen.closed;
  }

  /** Stop what goes on in the background, and close the session shown. */
  dispose(): void {
    this.#history?.close();
    if (this.#state.name === "reconnecting") this.#state.stopping.abort();
    if (this.#client !== this.#options.client) this.#client?.close();
  }

  /** Stop or start showing what is typed. */
  hide(isHidden: boolean): void {
    if (isHidden === this.#isHidden) return;
    this.#isHidden = isHidden;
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
              : "watching, ctrl+t takes control",
          ...scrolled,
          ...notice,
          ...(history === "" ? [] : [history]),
        ].join(" · ");
    }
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
    if (!this.#hasEnded) this.#end("the session stopped answering");
  }

  #end(reason: string): void {
    this.#state = { name: "ended", reason };
    this.#history?.close();
    this.#notice = "";
    this.#commands.ended();
    this.hide(false);
    this.#screen.draw();
  }

  /** Reconnect: start a new session with the same name, host and port. */
  #reconnect(): void {
    const stopping = new AbortController();
    const ended = this.#state;
    this.#state = { name: "reconnecting", stopping };
    this.#notice = "";
    const { links } = this.#options;
    const work = async () => {
      const { client, hello } = await reconnect({
        previous: this.#id,
        signal: stopping.signal,
        start: (signal) =>
          links.start(this.#name, this.#host, this.#port, signal),
        connect: () => links.connect(this.#name),
      });
      if (stopping.signal.aborted) {
        client.close();
        throw new Cancelled();
      }
      try {
        await this.begin(client, hello.session, false);
      } catch (error) {
        client.close();
        throw error;
      }
    };
    work().catch((error: unknown) => {
      if (this.#state.name !== "reconnecting") return;
      if (error instanceof Cancelled) this.#state = ended;
      else {
        const reason = messageOf(error);
        this.#state = { name: "failed", reason };
        this.#screen.list.add({ text: dim(`-- ${reason}`) });
      }
      this.#screen.draw();
    });
    this.#screen.draw();
  }

  async #handle(message: Message): Promise<void> {
    const history = this.#history;
    if (history === undefined) return;
    history.observe(message);
    if (history.receive(message)) return;
    const { list } = this.#screen;
    switch (message.type) {
      case "acquired":
        this.#commands.acquired(message.grant);
        this.#say("");
        return;
      case "revoked":
        if (this.#commands.revoked(message.grant))
          this.#say(
            message.reason === "takeover" ? "another client took control" : "",
          );
        return;
      case "settled":
        this.#commands.settled(message.id);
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
        // A finished line takes the place of the unfinished one.
        if (event.kind === "line") {
          this.#tailText = "";
          list.setUnfinished();
        }
        const isHidden = hidesInput(event);
        if (isHidden !== undefined) this.hide(isHidden);
        if (event.kind === "connection" && event.state === "open" && !replay)
          await this.#commands.acquire(false);
        break;
      }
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
    if (entry === undefined) return;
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

  async #failed(error: Extract<Message, { type: "error" }>): Promise<void> {
    if (error.id === "acquire") {
      this.#commands.acquired();
      this.#say(error.message);
    } else if (error.id === "release") {
      // Another client had taken it already.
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
    editor.setText(parts.join("\n"));
    this.#screen.draw();
  }

  #send(lines: readonly string[], isHidden: boolean): void {
    this.#screen.scroll.scrollToEnd();
    this.#say("");
    for (const text of lines) this.#commands.add({ text, isHidden });
  }

  #listenToKeys(): void {
    const { editor, tui } = this.#screen;
    editor.onSubmit = (text) => {
      if (text !== "") editor.addToHistory(text);
      this.#send(text.split("\n"), false);
    };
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
    if (matchesKey(key, "ctrl+c") && this.#state.name === "reconnecting")
      this.#state.stopping.abort();
    else if (matchesKey(key, "ctrl+c")) {
      if (isEmpty) this.#screen.close();
      else if (this.#isHidden) this.#secret.clear();
      else editor.setText("");
    } else if (matchesKey(key, "ctrl+d") && isEmpty) this.#screen.close();
    else if (matchesKey(key, "ctrl+t")) this.#changeControl();
    else if (matchesKey(key, "ctrl+shift+o")) this.#history?.load();
    else if (
      matchesKey(key, "ctrl+r") &&
      (name === "ended" || name === "failed")
    )
      this.#reconnect();
    else if (
      matchesKey(key, "enter") &&
      (this.#hasEnded || (!hasControl && !isAcquiring))
    )
      // Keep what was typed.
      this.#say(
        name === "playing"
          ? "nothing was sent: ctrl+t takes control first"
          : name === "reconnecting"
            ? "nothing was sent"
            : "nothing was sent: ctrl+r connects again",
      );
    else return false;
    this.#screen.draw();
    return true;
  }

  #changeControl(): void {
    const { hasControl, isAcquiring } = this.#commands;
    if (this.#hasEnded || isAcquiring) return;
    const change = hasControl
      ? this.#commands.release()
      : this.#commands.acquire(true);
    // If the kernel is gone, reading ends as well, and says so.
    change.catch(() => undefined);
  }
}
