/* Commands that clients offer to each other. The kernel gives them no meaning. */
import type { JsonObject } from "../session/event.ts";

export const maximumCommands = 32;
/** For a whole list, as JSON in UTF-8. */
export const maximumOfferBytes = 16 * 1024;
/** For the arguments of a call, and for a reply's text and data together. */
export const maximumCallBytes = 8 * 1024;
export const maximumTimeoutMilliseconds = 10 * 60 * 1000;

export interface CommandParameter {
  readonly name: string;
  readonly description?: string;
  /** A list has the only strings that are allowed. */
  readonly type: "string" | "number" | "boolean" | readonly string[];
  readonly required?: boolean;
  /** It takes all that is left of a line, spaces included. Only the last can. */
  readonly rest?: boolean;
  /** The client can be asked how what is typed for it could go on. */
  readonly completes?: boolean;
}

/** One way in which an argument could go on, as the whole argument. */
export interface CompletionItem {
  readonly value: string;
  readonly description?: string;
}

export interface OfferedCommand {
  readonly name: string;
  readonly description: string;
  /** In the order in which a user types them. */
  readonly parameters?: readonly CommandParameter[];
  /** A quick one has a deadline. A task runs until it ends or is cancelled. */
  readonly mode?: "quick" | "task";
}

export const isName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);

/** One line of 1 to 200 characters, none of them a control. */
export const isShortLine = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,200}$/u.test(value);

const isFlag = (value: unknown): boolean =>
  value === undefined || typeof value === "boolean";

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasDuplicates = (names: readonly string[]) =>
  new Set(names).size < names.length;

/** The length of a value as JSON in UTF-8, or undefined if it has none. */
export function jsonBytes(data: unknown): number | undefined {
  try {
    // Undefined for what JSON has no form for, whatever the types say.
    const text = JSON.stringify(data, (_key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value))
        throw new RangeError("non-finite number");
      return value;
    }) as string | undefined;
    return text === undefined
      ? undefined
      : new TextEncoder().encode(text).length;
  } catch {
    // Nested too deeply, or a number that JSON cannot hold.
    return undefined;
  }
}

function parseParameter(value: unknown): CommandParameter | string {
  if (!isObject(value)) return "a parameter must be an object";
  const { name, description, type, required, rest, completes } = value;
  if (!isName(name))
    return "a parameter's name must be a lowercase word of up to 32 letters, digits and hyphens";
  if (description !== undefined && !isShortLine(description))
    return `the description of "${name}" must be one line of up to 200 characters`;
  const isChoice =
    Array.isArray(type) &&
    type.length > 0 &&
    type.every(isShortLine) &&
    !hasDuplicates(type);
  if (type !== "string" && type !== "number" && type !== "boolean" && !isChoice)
    return `the type of "${name}" must be "string", "number", "boolean" or a list of different strings`;
  if (!isFlag(required) || !isFlag(rest) || !isFlag(completes))
    return `"required", "rest" and "completes" of "${name}" must be true or false`;
  if (rest === true && type !== "string")
    return `"${name}" takes the rest of the line, so it must be a string`;
  return {
    name,
    ...(description !== undefined && { description }),
    type: type as CommandParameter["type"],
    ...(required === true && { required }),
    ...(rest === true && { rest }),
    ...(completes === true && { completes }),
  };
}

function parseCommand(value: unknown): OfferedCommand | string {
  if (!isObject(value)) return "a command must be an object";
  const { name, description, parameters = [], mode } = value;
  if (!isName(name))
    return "a command's name must be a lowercase word of up to 32 letters, digits and hyphens";
  if (!isShortLine(description))
    return `"${name}" must have a description of one line and up to 200 characters`;
  if (mode !== undefined && mode !== "quick" && mode !== "task")
    return `the mode of "${name}" must be "quick" or "task"`;
  if (!Array.isArray(parameters) || parameters.length > 16)
    return `the parameters of "${name}" must be a list of up to 16`;
  const parsed: CommandParameter[] = [];
  for (const parameter of parameters) {
    const result = parseParameter(parameter);
    if (typeof result === "string") return `in "${name}", ${result}`;
    const previous = parsed.at(-1);
    if (previous?.rest === true)
      return `in "${name}", nothing can follow "${previous.name}", which takes the rest of the line`;
    if (result.required === true && previous && previous.required !== true)
      return `in "${name}", "${result.name}" is required, so it cannot follow one that is not`;
    parsed.push(result);
  }
  if (hasDuplicates(parsed.map((parameter) => parameter.name)))
    return `two parameters of "${name}" have the same name`;
  return {
    name,
    description,
    ...(parsed.length > 0 && { parameters: parsed }),
    ...(mode === "task" && { mode }),
  };
}

/** The commands without fields that nobody knows, or what is wrong with them. */
export function parseOffer(value: unknown): readonly OfferedCommand[] | string {
  if (!Array.isArray(value) || value.length > maximumCommands)
    return `"commands" must be a list of up to ${maximumCommands}`;
  const commands: OfferedCommand[] = [];
  for (const command of value) {
    const result = parseCommand(command);
    if (typeof result === "string") return result;
    commands.push(result);
  }
  if (hasDuplicates(commands.map(({ name }) => name)))
    return "two commands have the same name";
  if ((jsonBytes(commands) ?? Infinity) > maximumOfferBytes)
    return `"commands" must have at most ${maximumOfferBytes} UTF-8 bytes`;
  return commands;
}

export const isArguments = (value: unknown): value is JsonObject =>
  isObject(value) && (jsonBytes(value) ?? Infinity) <= maximumCallBytes;

/** What a provider says. It may have several lines, but no other controls. */
export const isCallText = (value: unknown): value is string =>
  typeof value === "string" &&
  /^(?:[^\p{Cc}\p{Cs}]|\n)*$/u.test(value) &&
  new TextEncoder().encode(value).length <= maximumCallBytes;

export const maximumCompletionItems = 20;

/** What is typed so far, which can be nothing. */
export const isTyped = (value: unknown): value is string =>
  value === "" || isShortLine(value);

export function parseItems(
  value: unknown,
): readonly CompletionItem[] | undefined {
  if (!Array.isArray(value) || value.length > maximumCompletionItems)
    return undefined;
  const items: CompletionItem[] = [];
  for (const item of value) {
    if (!isObject(item)) return undefined;
    const { value, description } = item;
    if (!isShortLine(value)) return undefined;
    if (description !== undefined && !isShortLine(description))
      return undefined;
    items.push({ value, ...(description !== undefined && { description }) });
  }
  return items;
}
