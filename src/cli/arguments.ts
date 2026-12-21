import { parseSize as parseWindow } from "../config/games.ts";

/** The user typed something that does not make sense. */
export class UsageError extends Error {
  override name = "UsageError";
}

/**
 * What an option takes. A `count` is a whole number, 0 or more. An `age` is
 * given like 90d and kept in milliseconds. A `size` is given like 1.5G and kept
 * in bytes.
 */
type OptionKind = "flag" | "count" | "directory" | "age" | "size" | "window";

const options = {
  json: "flag",
  after: "count",
  last: "count",
  history: "directory",
  detached: "flag",
  take: "flag",
  plain: "flag",
  force: "flag",
  all: "flag",
  "older-than": "age",
  keep: "size",
  delete: "flag",
  size: "window",
  follow: "flag",
} as const satisfies Record<string, OptionKind>;

export interface Options {
  json?: true;
  after?: number;
  last?: number;
  history?: string;
  detached?: true;
  take?: true;
  plain?: true;
  force?: true;
  all?: true;
  "older-than"?: number;
  keep?: number;
  delete?: true;
  size?: { readonly columns: number; readonly rows: number };
  follow?: true;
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

const hour = 60 * 60 * 1000;
const ages = { h: hour, d: 24 * hour, w: 7 * 24 * hour };
const sizes = { K: 1e3, M: 1e6, G: 1e9, T: 1e12 };

/** A number with a unit. The unit is required, so that none is assumed. */
function parseQuantity(
  text: string,
  units: Readonly<Record<string, number>>,
): number | undefined {
  const [, number, unit = ""] = /^(\d+(?:\.\d+)?)([A-Za-z])$/.exec(text) ?? [];
  const scale = Object.hasOwn(units, unit) ? units[unit] : undefined;
  if (number === undefined || scale === undefined) return undefined;
  const value = Math.round(Number(number) * scale);
  return Number.isSafeInteger(value) ? value : undefined;
}

function parseAge(text: string, what: string): number {
  const value = parseQuantity(text.toLowerCase(), ages);
  if (value === undefined)
    throw new UsageError(
      `${what} must be a number of hours, days or weeks, such as 12h, 90d or 8w, not "${text}"`,
    );
  return value;
}

function parseSize(text: string, what: string): number {
  // Both 1G and 1GB.
  const value = parseQuantity(text.toUpperCase().replace(/B$/, ""), sizes);
  if (value === undefined)
    throw new UsageError(
      `${what} must be a size with its unit, such as 500M or 1.5G, not "${text}"`,
    );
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
    else if (kind === "age") found[name] = parseAge(value, `--${name}`);
    else if (kind === "size") found[name] = parseSize(value, `--${name}`);
    else if (kind === "window") {
      const size = parseWindow(value);
      if (size === undefined)
        throw new UsageError(
          `--${name} must be columns by rows, such as 100x24, each from 1 to 65535, not "${value}"`,
        );
      found[name] = size;
    } else
      found[name] = value.startsWith("/") ? value : `${directory}/${value}`;
  }
  return { words, options: found };
}
