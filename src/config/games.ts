/*
 * The user's configuration file: each game's name, host and port, and what it
 * is told about the window. Only the command line reads it. A kernel is always
 * given its settings explicitly.
 */
import { isValidName, nameRule } from "../kernel/endpoint.ts";
import { hasCode, messageOf } from "../runtime/errors.ts";
import type { Locations } from "../runtime/locations.ts";
import type { Files } from "../storage/files.ts";
import { parseToml, TomlSyntaxError } from "./toml.ts";

/** What a game is told about the window. */
export interface WindowSetting {
  /** Whether the client in control may lend its own size. */
  readonly follow: boolean;
  /** The preset: what the game is told when no size is lent. */
  readonly columns: number;
  readonly rows: number;
}

export interface Game {
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly window: WindowSetting;
}

export interface Config {
  /** Settings for a game that is not in the file. */
  readonly window: WindowSetting;
  readonly games: ReadonlyMap<string, Game>;
}

/** Used when neither the game nor `[defaults]` says otherwise. */
export const builtInWindow: WindowSetting = {
  follow: false,
  columns: 100,
  rows: 24,
};

/** Without a file, there are no games. */
export const emptyConfig: Config = { window: builtInWindow, games: new Map() };

/** A file larger than this is surely not a configuration file. */
const maximumBytes = 1024 * 1024;

/** The file is missing something, or has something it should not. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

export const configPath = (locations: Locations) =>
  `${locations.config}/config.toml`;

/** A window setting as the file gives it: "follow", or a size. */
type WindowValue = { readonly follow: true } | { readonly size: Size };

interface Size {
  readonly columns: number;
  readonly rows: number;
}

/** A size such as "100x24", columns by rows, each from 1 to 65535. */
export function parseSize(text: string): Size | undefined {
  const [, columns, rows] = /^(\d{1,5})x(\d{1,5})$/.exec(text) ?? [];
  if (columns === undefined || rows === undefined) return undefined;
  const size = { columns: Number(columns), rows: Number(rows) };
  const fits = (value: number) => value >= 1 && value <= 65_535;
  return fits(size.columns) && fits(size.rows) ? size : undefined;
}

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  // Dates and times are objects with prototypes of their own.
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/** Check a table's keys against those it may have. */
function onlyKeys(
  table: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
): void {
  for (const key of Object.keys(table))
    if (!allowed.includes(key))
      throw new ConfigError(
        `${where === "" ? key : `${where}.${key}`} is not a setting Skeria knows`,
      );
}

function readWindow(value: unknown, where: string): WindowValue | undefined {
  if (value === undefined) return undefined;
  if (value === "follow") return { follow: true };
  const size = typeof value === "string" ? parseSize(value) : undefined;
  if (size === undefined)
    throw new ConfigError(
      `${where} must be "follow" or a size such as "100x24", columns by rows, each from 1 to 65535`,
    );
  return { size };
}

/** Where a key is, written as TOML would write it. */
const keyOf = (name: string) =>
  /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);

function readGame(name: string, value: unknown, defaults: WindowSetting): Game {
  const where = `games.${keyOf(name)}`;
  if (!isValidName(name))
    throw new ConfigError(`${where} cannot be the name of a game. ${nameRule}`);
  if (!isTable(value)) throw new ConfigError(`${where} must be a table`);
  onlyKeys(value, ["host", "port", "window"], where);
  const { host, port } = value;
  if (host === undefined) throw new ConfigError(`${where} needs a host`);
  if (typeof host !== "string" || host.trim() === "" || host !== host.trim())
    throw new ConfigError(`${where}.host must be a host name or an address`);
  if (port === undefined) throw new ConfigError(`${where} needs a port`);
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  )
    throw new ConfigError(`${where}.port must be a number from 1 to 65535`);
  const window = readWindow(value["window"], `${where}.window`);
  return {
    name,
    host,
    port,
    window:
      window === undefined
        ? defaults
        : "size" in window
          ? { follow: false, ...window.size }
          : { ...defaults, follow: true },
  };
}

/** Check and merge a configuration file's text. */
export function readConfig(text: string): Config {
  let document: Record<string, unknown>;
  try {
    document = parseToml(text);
  } catch (error) {
    if (!(error instanceof TomlSyntaxError)) throw error;
    throw new ConfigError(
      `line ${error.line}, column ${error.column}: ${error.message}`,
    );
  }
  onlyKeys(document, ["defaults", "games"], "");
  const { defaults = {}, games = {} } = document;
  if (!isTable(defaults)) throw new ConfigError("defaults must be a table");
  if (!isTable(games)) throw new ConfigError("games must be a table");
  onlyKeys(defaults, ["window"], "defaults");
  const window = readWindow(defaults["window"], "defaults.window");
  const preset: WindowSetting =
    window === undefined
      ? builtInWindow
      : "size" in window
        ? { follow: false, ...window.size }
        : { ...builtInWindow, follow: true };
  const found = new Map<string, Game>();
  for (const [name, value] of Object.entries(games))
    found.set(name, readGame(name, value, preset));
  return { window: preset, games: found };
}

/**
 * Read the configuration file. Without one, there are no games. A problem says
 * where the file is.
 */
export async function loadConfig(
  locations: Locations,
  files: Pick<Files, "read">,
): Promise<Config> {
  const path = configPath(locations);
  const pieces: Uint8Array[] = [];
  let length = 0;
  try {
    for await (const piece of files.read(path)) {
      length += piece.length;
      if (length > maximumBytes)
        throw new ConfigError(`${path} is larger than 1 MB`);
      // Each piece is valid only until the next.
      pieces.push(piece.slice());
    }
  } catch (error) {
    if (hasCode(error, "ENOENT")) return emptyConfig;
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`${path} cannot be read: ${messageOf(error)}`);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.length;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ConfigError(`${path} is not UTF-8 text`);
  }
  try {
    return readConfig(text);
  } catch (error) {
    if (error instanceof ConfigError)
      throw new ConfigError(`${path}: ${error.message}`);
    throw error;
  }
}
