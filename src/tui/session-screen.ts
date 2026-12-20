/* Plays a running session: its output, a line about it, and a composer. */
import type { Screen } from "./screen.ts";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import { CommandQueue, type Command } from "../cli/command-queue.ts";
import { hidesInput } from "../cli/hidden-input.ts";
import type { KernelClient } from "../cli/kernel-client.ts";
import { readableKinds, Renderer, styled } from "../cli/render.ts";
import { hasCode, messageOf } from "../runtime/errors.ts";
import type { Message } from "../service/messages.ts";
import {
  HistoryBackfill,
  HistoryBackfillMode,
  maximumScrollbackEvents,
} from "./history-backfill.ts";
import { Secret } from "./secret.ts";
import { dim } from "./styles.ts";
import type { Entry } from "./virtual-list.ts";

export interface SessionScreenOptions {
  readonly screen: Screen;
  readonly client: KernelClient;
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
  const { screen, client, last, takeover } = options;
  try {
    const { name, session: id } = await client.expect("hello");
    await client.request("status");
    const { status } = await client.expect("status");
    const session = new SessionScreen(name, id, options);
    session.hide(status.serverEchoes);
    await client.request("subscribe", { last, kinds: readableKinds });
    if (status.connection.name === "connected") await session.acquire(takeover);
    await session.run();
  } catch (error) {
    // The terminal must be as before when somebody prints this.
    screen.close();
    await screen.closed;
    throw error;
  } finally {
    client.close();
  }
}

const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;

// Separate builds can select a mode for measurement. Normal builds use Off.
declare const BUILD_HISTORY_BACKFILL: HistoryBackfillMode | undefined;
declare const BUILD_DEFER_HISTORY_INSERTION: boolean | undefined;
const historyBackfillMode =
  typeof BUILD_HISTORY_BACKFILL === "undefined"
    ? HistoryBackfillMode.Off
    : BUILD_HISTORY_BACKFILL;
const deferAutomaticInsertion =
  typeof BUILD_DEFER_HISTORY_INSERTION !== "undefined" &&
  BUILD_DEFER_HISTORY_INSERTION;

class SessionScreen {
  readonly #name: string;
  readonly #options: SessionScreenOptions;
  readonly #screen: Screen;
  readonly #secret: Secret;
  readonly #commands: CommandQueue;
  readonly #renderer: Renderer;
  readonly #history: HistoryBackfill;
  #isHidden = false;
  #hasEnded = false;
  #notice = "";
  #tailText = "";
  /** Commands that were not sent, to be put back into the composer. */
  #returned: string[] = [];

  constructor(name: string, id: string, options: SessionScreenOptions) {
    this.#name = name;
    this.#options = options;
    this.#renderer = new Renderer({
      unfinished: false,
      color: options.color,
      plainUnderlines: true,
    });
    this.#commands = new CommandQueue({
      request: (op, fields) => options.client.request(op, fields),
      refused: (command, reason) => {
        this.#refused(command, reason);
      },
      idle: () => {
        this.#giveBack();
      },
      // Reading ends as well, and says so.
      failed: () => undefined,
    });
    this.#screen = options.screen;
    this.#history = new HistoryBackfill({
      session: id,
      list: this.#screen.list,
      mode: historyBackfillMode,
      deferAutomaticInsertion,
      atTop: () => {
        const { scroll } = this.#screen;
        return (
          scroll.viewportHeight > 0 &&
          !scroll.isFollowingEnd &&
          scroll.scrollTop === 0
        );
      },
      request: (page) =>
        options.client.request("history", { ...page, kinds: readableKinds }),
      render: (item) =>
        this.#entry(item.type === "event" ? { ...item, replay: true } : item),
      draw: () => {
        this.#screen.draw();
      },
    });
    if (
      historyBackfillMode === HistoryBackfillMode.AtTop ||
      (historyBackfillMode === HistoryBackfillMode.All &&
        deferAutomaticInsertion)
    )
      this.#screen.list.onViewportSettled = () => {
        this.#history.viewportSettled();
      };
    this.#screen.closing.addEventListener(
      "abort",
      () => {
        this.#history.close();
      },
      { once: true },
    );
    if (this.#screen.closing.aborted) this.#history.close();
    this.#screen.status = () => this.#describe();
    this.#screen.compose(this.#screen.editor);
    this.#secret = new Secret(() => {
      this.#screen.draw();
    });
    this.#listenToKeys();
  }

  async run(): Promise<void> {
    this.#listen().catch((error: unknown) => {
      this.#screen.close(
        error instanceof Error ? error : new Error(messageOf(error)),
      );
    });
    await this.#screen.closed;
  }

  async acquire(takeover: boolean): Promise<void> {
    await this.#commands.acquire(takeover);
  }

  /** Stop or start showing what is typed. */
  hide(isHidden: boolean): void {
    if (isHidden === this.#isHidden) return;
    this.#isHidden = isHidden;
    // What is in the composer stays there until it returns.
    this.#secret.clear();
    this.#screen.compose(isHidden ? this.#secret : this.#screen.editor);
  }

  #describe(): string {
    const { hasControl, isAcquiring } = this.#commands;
    return [
      this.#name,
      this.#hasEnded
        ? "ended, ctrl+c leaves"
        : hasControl
          ? "in control"
          : isAcquiring
            ? "asking for control"
            : "watching, ctrl+t takes control",
      ...(this.#screen.scroll.isFollowingEnd ? [] : ["scrolled back"]),
      ...(this.#notice === "" ? [] : [this.#notice]),
      ...(this.#history.notice === "" ? [] : [this.#history.notice]),
    ].join(" · ");
  }

  #say(notice: string): void {
    this.#notice = notice;
    this.#screen.draw();
  }

  async #listen(): Promise<void> {
    for (;;) {
      const message = await this.#options.client
        .receive()
        .catch((error: unknown) => {
          // A kernel that was killed may reset the connection.
          if (this.#hasEnded || hasCode(error, "ECONNRESET")) return undefined;
          throw error;
        });
      if (message === undefined) break;
      await this.#handle(message);
      this.#screen.draw();
    }
    if (!this.#hasEnded) this.#end("the session stopped answering");
  }

  #end(notice: string): void {
    this.#hasEnded = true;
    this.#history.close();
    this.#notice = notice;
    this.#commands.ended();
    this.hide(false);
    this.#screen.draw();
  }

  async #handle(message: Message): Promise<void> {
    this.#history.observe(message);
    if (this.#history.receive(message)) return;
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
          this.#history.activity();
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
    if (list.count > maximumScrollbackEvents) {
      const evicted = list.removeOldest()?.through;
      if (evicted !== undefined) this.#history.evicted(evicted);
    }
    this.#history.activity();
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
      this.#history.activity();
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
    if (matchesKey(key, "ctrl+c")) {
      if (isEmpty) this.#screen.close();
      else if (this.#isHidden) this.#secret.clear();
      else editor.setText("");
    } else if (matchesKey(key, "ctrl+d") && isEmpty) this.#screen.close();
    else if (matchesKey(key, "ctrl+t")) this.#changeControl();
    else if (matchesKey(key, "ctrl+shift+o")) this.#history.load();
    else if (
      matchesKey(key, "enter") &&
      (this.#hasEnded || (!hasControl && !isAcquiring))
    )
      // Keep what was typed.
      this.#say(
        this.#hasEnded
          ? "nothing was sent"
          : "nothing was sent: ctrl+t takes control first",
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
