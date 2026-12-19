/** The user typed something that does not make sense. */
export class UsageError extends Error {
  override name = "UsageError";
}

/** What an option takes. A `count` is a whole number, 0 or more. */
type OptionKind = "flag" | "count" | "directory";

const options = {
  json: "flag",
  after: "count",
  last: "count",
  history: "directory",
  detached: "flag",
  take: "flag",
  force: "flag",
  all: "flag",
} as const satisfies Record<string, OptionKind>;

export interface Options {
  json?: true;
  after?: number;
  last?: number;
  history?: string;
  detached?: true;
  take?: true;
  force?: true;
  all?: true;
}

export interface Arguments {
  readonly words: readonly string[];
  readonly options: Options;
}

const isOption = (name: string): name is keyof typeof options =>
  Object.hasOwn(options, name);

export function parseCount(text: string, what: string): number {
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value))
    throw new UsageError(`${what} must be a whole number, not "${text}"`);
  return value;
}

export function parsePort(text: string): number {
  const port = parseCount(text, "the port");
  if (port < 1 || port > 65_535)
    throw new UsageError("the port must be from 1 to 65535");
  return port;
}

/** Options may come anywhere, as `--after 5` or `--after=5`. Nothing after `--` is one. */
export function parseArguments(
  args: readonly string[],
  directory: string,
): Arguments {
  const words: string[] = [];
  const found: Record<string, unknown> = {};
  const rest = [...args];
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (arg === "--") {
      words.push(...rest);
      break;
    }
    if (!arg.startsWith("--")) {
      words.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const name = arg.slice(2, equals === -1 ? undefined : equals);
    if (!isOption(name)) throw new UsageError(`unknown option --${name}`);
    const kind = options[name];
    if (kind === "flag") {
      if (equals !== -1) throw new UsageError(`--${name} takes no value`);
      found[name] = true;
      continue;
    }
    const value = equals === -1 ? rest.shift() : arg.slice(equals + 1);
    if (value === undefined || value === "")
      throw new UsageError(`--${name} needs a value`);
    if (kind === "count") found[name] = parseCount(value, `--${name}`);
    else found[name] = value.startsWith("/") ? value : `${directory}/${value}`;
  }
  return { words, options: found };
}
