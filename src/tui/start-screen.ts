/* Chooses a running session, or starts one. */
import type { Screen } from "./screen.ts";
import type { Component, Focusable } from "@earendil-works/pi-tui";
import { Input } from "@earendil-works/pi-tui/dist/components/input.js";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import {
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui/dist/utils.js";
import type { KernelClient } from "../cli/kernel-client.ts";
import type { FormProblem, NewSession } from "../cli/new-session.ts";
import { messageOf } from "../runtime/errors.ts";
import { dim } from "./styles.ts";

export interface SessionChoice {
  readonly name: string;
  readonly description: string;
}

export interface StartScreenOptions {
  readonly screen: Pick<Screen, "fill" | "draw" | "close" | "closed" | "tui">;
  readonly sessions: () => Promise<readonly SessionChoice[]>;
  readonly check: (session: NewSession) => FormProblem | undefined;
  readonly start: (session: NewSession, signal: AbortSignal) => Promise<void>;
  readonly connect: (name: string) => Promise<KernelClient>;
}

/**
 * Returns a connection to the session to play, and leaves the screen open for
 * it. Returns undefined if the user left instead.
 */
export async function chooseSession(
  options: StartScreenOptions,
): Promise<KernelClient | undefined> {
  const { screen } = options;
  const start = new StartScreen(options);
  const stopListening = screen.tui.addInputListener((key) =>
    start.pressed(key) ? { consume: true } : undefined,
  );
  screen.fill(start);
  start.refresh(true);
  try {
    return await Promise.race([
      start.chosen,
      screen.closed.then(() => undefined),
    ]);
  } finally {
    stopListening();
    // The program is about to end, so do not leave half a start behind.
    await start.cancel();
  }
}

const fields = ["name", "host", "port"] as const;
const examples = { name: "demo", host: "localhost", port: "4000" };
/** Rows that are not sessions. */
const otherRows = 12;

const printable = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

export class StartScreen implements Component, Focusable {
  readonly #options: StartScreenOptions;
  readonly #inputs = fields.map(
    (field) =>
      new Input({
        prompt: `  ${field.padEnd(6)}`,
        placeholder: examples[field],
        placeholderStyle: dim,
      }),
  );
  readonly #chosen = Promise.withResolvers<KernelClient>();
  #sessions: readonly SessionChoice[] | undefined;
  /** A session, and after the last one, a field of the form. */
  #selected = 0;
  #notice = "";
  /** What is being done, during which only cancelling is possible. */
  #work: { readonly done: Promise<void>; cancel?: () => void } | undefined;
  focused = false;

  constructor(options: StartScreenOptions) {
    this.#options = options;
  }

  get chosen(): Promise<KernelClient> {
    return this.#chosen.promise;
  }

  /** Find the running sessions. The first time, also select one. */
  refresh(isFirst = false): void {
    this.#options.sessions().then(
      (sessions) => {
        const isInForm = this.#field !== undefined;
        const field = this.#field ?? 0;
        // Do not move away from a form that is being filled in.
        const isUntouched = this.#inputs.every((it) => it.getValue() === "");
        this.#sessions = sessions;
        this.#selected =
          isInForm && !(isFirst && isUntouched)
            ? sessions.length + field
            : Math.min(isFirst ? 0 : this.#selected, sessions.length);
        this.#options.screen.draw();
      },
      (error: unknown) => {
        this.#sessions = [];
        this.#say(messageOf(error));
      },
    );
  }

  /** Cancel what is being done, and wait until that is over. */
  async cancel(): Promise<void> {
    this.#work?.cancel?.();
    await this.#work?.done;
  }

  /** The number of the selected field, or undefined if it is a session. */
  get #field(): number | undefined {
    const at = this.#selected - (this.#sessions?.length ?? 0);
    return at < 0 ? undefined : at;
  }

  #say(notice: string): void {
    this.#notice = notice;
    this.#options.screen.draw();
  }

  /** Returns false if the key is for the selected field. */
  pressed(key: string): boolean {
    const { screen } = this.#options;
    if (matchesKey(key, "ctrl+c") || matchesKey(key, "ctrl+d")) {
      if (this.#work === undefined) screen.close();
      else this.#work.cancel?.();
    } else if (this.#work !== undefined) return true;
    else if (matchesKey(key, "up") || matchesKey(key, "shift+tab"))
      this.#move(-1);
    else if (matchesKey(key, "down") || matchesKey(key, "tab")) this.#move(1);
    else if (matchesKey(key, "enter")) this.#enter();
    else return false;
    screen.draw();
    return true;
  }

  #move(by: number): void {
    const count = (this.#sessions?.length ?? 0) + fields.length;
    this.#selected = (this.#selected + by + count) % count;
  }

  #enter(): void {
    const field = this.#field;
    if (field === undefined) {
      const session = this.#sessions?.[this.#selected];
      if (session !== undefined) this.#open(session.name);
    } else if (field < fields.length - 1) this.#move(1);
    else this.#start();
  }

  /** Do something, and show why it failed. */
  #do(notice: string, work: () => Promise<void>, cancel?: () => void): void {
    this.#say(notice);
    const done = work()
      .then(
        () => undefined,
        (error: unknown) => {
          this.#say(messageOf(error));
          // A session may have ended since, or somebody has started it.
          this.refresh();
        },
      )
      .finally(() => {
        this.#work = undefined;
      });
    this.#work = { done, ...(cancel !== undefined && { cancel }) };
  }

  async #connect(name: string): Promise<void> {
    this.#chosen.resolve(await this.#options.connect(name));
  }

  #open(name: string): void {
    this.#do(`opening ${name}`, () => this.#connect(name));
  }

  #start(): void {
    const [name = "", host = "", port = ""] = this.#inputs.map((it) =>
      it.getValue().trim(),
    );
    const session = { name, host, port };
    const problem = this.#options.check(session);
    if (problem !== undefined) {
      this.#selected =
        (this.#sessions?.length ?? 0) + fields.indexOf(problem.field);
      this.#say(problem.message);
      return;
    }
    const stopping = new AbortController();
    this.#do(
      `connecting to ${host}:${port}, ctrl+c cancels`,
      async () => {
        await this.#options.start(session, stopping.signal);
        await this.#connect(name);
      },
      () => {
        stopping.abort();
      },
    );
  }

  handleInput(key: string): void {
    if (this.#work !== undefined) return;
    this.#inputs[this.#field ?? -1]?.handleInput(key);
    this.#options.screen.draw();
  }

  render(width: number): string[] {
    const { rows } = this.#options.screen.tui.terminal;
    const field = this.#field;
    for (const [at, input] of this.#inputs.entries())
      input.focused = this.focused && at === field;
    return [
      "ske",
      "",
      dim("Running sessions"),
      ...this.#sessionRows(Math.max(1, rows - otherRows)),
      "",
      dim("New session"),
      ...this.#inputs.flatMap((input, at) =>
        at === field
          ? input.render(width)
          : [`  ${(fields[at] ?? "").padEnd(6)}${this.#value(at)}`],
      ),
      "",
      ...wrapTextWithAnsi(printable(this.#notice), width),
      dim("up and down select · enter opens or connects · ctrl+c leaves"),
    ].map((row) => truncateToWidth(row, width));
  }

  #value(at: number): string {
    const value = this.#inputs[at]?.getValue() ?? "";
    const field = fields[at];
    if (value !== "" || field === undefined) return printable(value);
    return dim(examples[field]);
  }

  /** As many as fit, around the selected one. */
  #sessionRows(limit: number): string[] {
    const sessions = this.#sessions;
    if (sessions === undefined) return [dim("  looking for them")];
    if (sessions.length === 0) return [dim("  none")];
    const first = Math.min(
      Math.max(0, this.#selected - limit + 1),
      Math.max(0, sessions.length - limit),
    );
    return sessions
      .slice(first, first + limit)
      .map(({ description }, at) =>
        first + at === this.#selected
          ? `\u001b[7m> ${printable(description)}\u001b[27m`
          : `  ${printable(description)}`,
      );
  }

  invalidate(): void {
    // Nothing is remembered.
  }
}
