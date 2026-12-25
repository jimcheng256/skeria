/** Preview a developer workspace. Never launch a process or contact a session. */
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { readConfig } from "../src/config/games.ts";
import { parseToml } from "../src/config/toml.ts";
import { locate } from "../src/runtime/locations.ts";

const usage =
  "Usage: node examples/workspace-plan.ts PROFILE [--running] [--reuse CLIENT]...";

function table(value: unknown, where: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== null &&
      Object.getPrototypeOf(value) !== Object.prototype)
  )
    throw new Error(`${where} must be a table`);
  return value as Record<string, unknown>;
}

function command(value: unknown, name: string, game: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every(
      (part): part is string =>
        typeof part === "string" && !part.includes("\0"),
    ) ||
    !value[0]?.trim()
  )
    throw new Error(
      `${name} needs an executable and optional arguments in a string array`,
    );
  return [...value, game];
}

function available(file: string): boolean {
  const paths = file.includes("/")
    ? [file]
    : (process.env["PATH"] ?? "")
        .split(":")
        .filter(Boolean)
        .map((dir) => join(dir, file));
  return paths.some((path) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

function preview() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      running: { type: "boolean" },
      reuse: { type: "string", multiple: true },
    },
  });
  const [name] = positionals;
  const reuse = new Set(values.reuse);
  if (!name || positionals.length !== 1 || (reuse.size && !values.running))
    throw new Error(usage);
  const { config } = locate(process.env, homedir());
  const read = (file: string) => readFileSync(join(config, file), "utf8");
  const root = parseToml(read("workspaces.toml"));
  if (Object.keys(root).some((key) => key !== "profiles"))
    throw new Error("Expected only [profiles.NAME] tables");
  const profiles = table(root["profiles"], "profiles");
  if (!Object.hasOwn(profiles, name))
    throw new Error(`Unknown profile ${name}`);
  const profile = table(profiles[name], name);
  for (const key of Object.keys(profile))
    if (!["game", "launcher", "clients"].includes(key))
      throw new Error(`Unknown profile setting ${key}`);
  const game = profile["game"];
  if (
    typeof game !== "string" ||
    !readConfig(read("config.toml")).games.has(game)
  )
    throw new Error(`${name} needs a game defined in config.toml`);
  const clients = table(profile["clients"] ?? {}, "clients");
  for (const key of reuse)
    if (!Object.hasOwn(clients, key)) throw new Error(`Unknown client ${key}`);

  const missing: string[] = [];
  function step(role: string, argv: string[], action: string) {
    const [file] = argv;
    if (!file || (file.includes("/") && !isAbsolute(file)))
      throw new Error(`${role} needs a command on PATH or an absolute path`);
    if (action !== "reuse" && !available(file)) {
      missing.push(role);
      return { role, action: "missing", argv };
    }
    return { role, action, argv };
  }
  const launcher = step(
    "launcher",
    command(profile["launcher"], "launcher", game),
    "layout",
  );
  const tui = step(
    "tui",
    ["ske", "play", game],
    values.running ? "join" : "start-and-join",
  );
  const companions = Object.entries(clients).map(([key, value]) => {
    if (!key || key === "launcher" || key === "tui")
      throw new Error(`Invalid client name "${key}"`);
    return step(
      key,
      command(value, key, game),
      reuse.has(key) ? "reuse" : "attach",
    );
  });
  return { profile: name, game, launcher, tui, clients: companions, missing };
}

try {
  const plan = preview();
  console.log(JSON.stringify(plan, null, 2));
  if (plan.missing.length) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
