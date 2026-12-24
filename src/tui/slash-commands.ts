/*
 * Commands for this program and for other clients, which start with a slash.
 * They are never sent to the game.
 */
import type {
  AutocompleteItem,
  AutocompleteProvider,
  AutocompleteSuggestions,
} from "@earendil-works/pi-tui/dist/autocomplete.js";
import { fuzzyFilter } from "@earendil-works/pi-tui/dist/fuzzy.js";
import type {
  CommandParameter,
  CompletionItem,
  OfferedCommand,
} from "../service/commands.ts";
import type { Message } from "../service/messages.ts";
import type { JsonObject } from "../session/event.ts";

export type Offers = Extract<Message, { type: "commands" }>["clients"];

const builtIns = {
  help: "List the commands",
  control: "Take control, or give it back",
  stop: "Stop a command or an activity that is still running",
  reconnect: "Connect again after the session has ended or been lost",
  quit: "Leave. The session goes on",
} as const;

export type BuiltIn = keyof typeof builtIns;

const isBuiltIn = (name: string): name is BuiltIn =>
  Object.hasOwn(builtIns, name);

export type SlashAction =
  | {
      readonly type: "built-in";
      readonly name: Exclude<BuiltIn, "stop">;
    }
  | { readonly type: "stop"; readonly what: Stoppable }
  | {
      readonly type: "call";
      readonly to: number;
      readonly command: string;
      readonly arguments: JsonObject;
    }
  /** Nothing can be done, and why. The composer gets the text back. */
  | {
      readonly type: "problem";
      readonly notice: string;
      readonly text: string;
    };

/** A call of this program or an activity of any client, by its number. */
export interface Stoppable {
  readonly kind: "call" | "activity";
  readonly number: number;
  readonly title: string;
}

interface Listed {
  /** With the slash, and the client's number if the name alone is not enough. */
  readonly name: string;
  readonly hint: string;
  readonly description: string;
}

/** Several lines are always for the game. */
export const isSlashCommand = (text: string): boolean =>
  text.startsWith("/") && !text.includes("\n");

/** What the game gets: a backslash lets a line begin with a slash. */
export const unescapeSlash = (text: string): string =>
  text.startsWith("\\/") && !text.includes("\n") ? text.slice(1) : text;

/** The opposite, for text that goes back into the composer. */
export const escapeSlash = (text: string): string =>
  isSlashCommand(text) ? `\\${text}` : text;

function hintOf({ name, type, required }: CommandParameter): string {
  const hint = typeof type === "string" ? name.toUpperCase() : type.join("|");
  return required === true ? hint : `[${hint}]`;
}

const hintsOf = ({ parameters = [] }: OfferedCommand): string =>
  parameters.map(hintOf).join(" ");

/** The arguments in a line, or what is wrong with them. */
function readArguments(
  { parameters = [] }: OfferedCommand,
  line: string,
): JsonObject | string {
  const values: Record<string, string | number | boolean> = {};
  let left = line.trim();
  for (const { name, type, required, rest } of parameters) {
    if (left === "") {
      if (required === true) return `needs ${name.toUpperCase()}`;
      break;
    }
    const word = rest === true ? left : (/^\S+/.exec(left)?.[0] ?? "");
    left = left.slice(word.length).trimStart();
    if (type === "number") {
      const value = Number(word);
      if (!Number.isFinite(value))
        return `needs a number for ${name.toUpperCase()}`;
      values[name] = value;
    } else if (type === "boolean") {
      if (word !== "true" && word !== "false")
        return `needs true or false for ${name.toUpperCase()}`;
      values[name] = word === "true";
    } else if (typeof type !== "string" && !type.includes(word))
      return `needs one of these for ${name.toUpperCase()}: ${type.join(", ")}`;
    else values[name] = word;
  }
  return left === "" ? values : `does not take "${left}"`;
}

/** The parameter that the end of a line is for, and what is typed for it. */
function parameterAt(
  { parameters = [] }: OfferedCommand,
  line: string,
): { parameter: CommandParameter; text: string; isLast: boolean } | undefined {
  let left = line.trimStart();
  for (const [index, parameter] of parameters.entries()) {
    const isLast = index === parameters.length - 1;
    const word = /^(\S+)\s+/.exec(left);
    if (parameter.rest === true || word === null)
      return { parameter, text: left, isLast };
    left = left.slice(word[0].length);
  }
  return undefined;
}

/** Asks another client how an argument could go on. */
export type Complete = (
  question: {
    readonly to: number;
    readonly command: string;
    readonly parameter: string;
    readonly text: string;
  },
  signal: AbortSignal,
) => Promise<readonly CompletionItem[]>;

export class SlashCommands implements AutocompleteProvider {
  /** What the other clients offer now. */
  offers: Offers = [];
  /** What `/stop` can stop now, the newest last. */
  running: () => readonly Stoppable[] = () => [];
  readonly #complete: Complete;
  /** The line that the menu was last made for. */
  #menuFor: string | undefined;
  /** Whether a choice in the menu is followed by more arguments. */
  #hasMore = false;

  constructor(complete: Complete = () => Promise.resolve([])) {
    this.#complete = complete;
  }

  /**
   * What Enter does with the menu open: run the choice, only insert it because
   * more is to follow, or ignore it because the line has changed since.
   */
  choiceFor(line: string): "run" | "insert" | "ignore" {
    if (line !== this.#menuFor) return "ignore";
    return this.#hasMore ? "insert" : "run";
  }

  #find(name: string, number: string | undefined) {
    return this.offers.flatMap(({ client, commands }) =>
      commands
        .filter((command) => command.name === name)
        .filter(() => number === undefined || client.number === Number(number))
        .map((command) => ({ to: client.number, command })),
    );
  }

  /** What can be stopped, with a number after a title that is not unique. */
  #named(): { readonly name: string; readonly what: Stoppable }[] {
    const running = this.running();
    return running.map((what) => {
      const { title, number } = what;
      const isUnique =
        running.filter((one) => one.title === title).length === 1;
      return { name: isUnique ? title : `${title} #${number}`, what };
    });
  }

  /** Those of other clients first, because the others are always the same. */
  list(): readonly Listed[] {
    const count = new Map<string, number>();
    for (const { commands } of this.offers)
      for (const { name } of commands)
        count.set(name, (count.get(name) ?? 0) + 1);
    const offered = this.offers.flatMap(({ client, commands }) =>
      commands.map((command) => {
        const { name, description } = command;
        const isUnique = count.get(name) === 1 && !isBuiltIn(name);
        const from = [client.name, `#${client.number}`].filter(Boolean);
        return {
          name: isUnique ? `/${name}` : `/${name}@${client.number}`,
          hint: hintsOf(command),
          description: `${description} · ${from.join(" ")}`,
        };
      }),
    );
    const own = Object.entries(builtIns).map(([name, description]) => ({
      name: `/${name}`,
      hint: name === "stop" ? "[WHAT]" : "",
      description,
    }));
    return [...offered, ...own];
  }

  /** What to do about a line that is a slash command. */
  read(text: string): SlashAction {
    const problem = (notice: string, kept = text): SlashAction => ({
      type: "problem",
      notice,
      text: kept,
    });
    const [, name = "", number, line = ""] =
      /^\/([^\s@]*)(?:@(\d+))?(?:\s+(.*))?$/.exec(text) ?? [];
    if (number === undefined && name === "stop") {
      const named = this.#named();
      const wanted = line.trim().toLowerCase();
      const exact = named.filter((one) => one.name.toLowerCase() === wanted);
      const found =
        exact.length > 0
          ? exact
          : named.filter((one) => one.name.toLowerCase().includes(wanted));
      const [first] = found;
      if (named.length === 0) return problem("nothing is running", "");
      if (first === undefined) return problem("nothing like that is running");
      if (found.length === 1) return { type: "stop", what: first.what };
      return problem(
        `say which to stop: ${found.map(({ name }) => name).join(", ")}`,
        wanted === "" ? "/stop " : text,
      );
    }
    if (number === undefined && isBuiltIn(name) && name !== "stop")
      return line === ""
        ? { type: "built-in", name }
        : problem(`/${name} takes nothing after it`);
    const found = this.#find(name, number);
    const [first] = found;
    if (first === undefined)
      return problem(
        "no such command: /help lists them, and \\/ starts a line for the game",
      );
    if (found.length > 1)
      return problem(
        `several clients offer that: ${found.map(({ to }) => `/${name}@${to}`).join(", ")}`,
      );
    const { to, command } = first;
    const values = readArguments(command, line);
    if (typeof values !== "string")
      return { type: "call", to, command: name, arguments: values };
    const shown = number === undefined ? `/${name}` : `/${name}@${number}`;
    return problem(
      `${[shown, hintsOf(command)].filter(Boolean).join(" ")} ${values}`,
      // Ready for what is missing.
      line === "" ? `${shown} ` : text,
    );
  }

  async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    {
      force,
      signal,
    }: { readonly force?: boolean; readonly signal: AbortSignal },
  ): Promise<AutocompleteSuggestions | null> {
    const line = lines[0] ?? "";
    const prefix = line.slice(0, cursorCol);
    const isName =
      lines.length === 1 &&
      cursorLine === 0 &&
      /^\/\S*$/.test(prefix) &&
      /^(\s|$)/.test(line.slice(cursorCol));
    if (force === true) return null;
    if (!isName)
      return lines.length === 1 && cursorCol === line.length
        ? await this.#argumentsFor(line, signal)
        : null;
    const found = fuzzyFilter([...this.list()], prefix.slice(1), ({ name }) =>
      name.slice(1),
    );
    const items = found.map(({ name, hint, description }) => ({
      value: name,
      label: hint === "" ? name : `${name} ${hint}`,
      description,
    }));
    if (items.length === 0) return null;
    this.#menuFor = line;
    this.#hasMore = false;
    return { items, prefix };
  }

  async #argumentsFor(
    line: string,
    signal: AbortSignal,
  ): Promise<AutocompleteSuggestions | null> {
    const [, name = "", number, rest = ""] =
      /^\/([^\s@]+)(?:@(\d+))?\s+(.*)$/.exec(line) ?? [];
    if (number === undefined && name === "stop") {
      const wanted = rest.toLowerCase();
      const items = this.#named()
        .filter(({ name }) => name.toLowerCase().includes(wanted))
        .map(({ name }) => ({ value: name, label: name }));
      if (items.length === 0) return null;
      this.#menuFor = line;
      this.#hasMore = false;
      return { items, prefix: rest };
    }
    if (number === undefined && isBuiltIn(name)) return null;
    const [first, ...others] = this.#find(name, number);
    if (first === undefined || others.length > 0) return null;
    const { to, command } = first;
    const at = parameterAt(command, rest);
    if (at === undefined || at.text === "") return null;
    const { parameter, text, isLast } = at;
    const found =
      typeof parameter.type !== "string"
        ? parameter.type
            .filter((choice) => choice.startsWith(text))
            .map((value): CompletionItem => ({ value }))
        : parameter.completes === true
          ? await this.#complete(
              { to, command: name, parameter: parameter.name, text },
              signal,
            )
          : [];
    if (found.length === 0 || signal.aborted) return null;
    this.#menuFor = line;
    this.#hasMore = !isLast;
    const items = found.map(({ value, description }) => ({
      value,
      label: value,
      ...(description !== undefined && { description }),
    }));
    return { items, prefix: text };
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    const line = lines[cursorLine] ?? "";
    // The menu can be older than what was typed. Then what was typed counts.
    if (line !== this.#menuFor) return { lines, cursorLine, cursorCol };
    if (/\s/.test(line.slice(0, cursorCol))) {
      const start = line.slice(0, cursorCol - prefix.length) + item.value;
      const completed = this.#hasMore ? `${start} ` : start;
      return {
        lines: lines.with(cursorLine, completed),
        cursorLine,
        cursorCol: completed.length,
      };
    }
    const completed = `${item.value} `;
    return {
      lines: lines.with(
        cursorLine,
        completed + line.slice(cursorCol).trimStart(),
      ),
      cursorLine,
      cursorCol: completed.length,
    };
  }

  /** Tab does nothing outside of the menu. */
  shouldTriggerFileCompletion(): boolean {
    return false;
  }
}
