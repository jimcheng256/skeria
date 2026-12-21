import { loadConfig } from "../config/games.ts";
import { endpointFor } from "../kernel/endpoint.ts";
import { messageOf } from "../runtime/errors.ts";
import { systemFiles } from "../runtime/files.ts";
import { launch } from "../runtime/launch.ts";
import type { Locations } from "../runtime/locations.ts";
import { parsePort } from "./arguments.ts";
import { KernelClient } from "./kernel-client.ts";
import { reconnect } from "./reconnect.ts";

/** As typed by the user. */
export interface NewSession {
  readonly name: string;
  readonly host: string;
  readonly port: string;
}

export interface FormProblem {
  readonly field: keyof NewSession;
  readonly message: string;
}

/** Returns the first thing to correct, if any. */
export function checkNewSession(
  { name, host, port }: NewSession,
  locations: Locations,
): FormProblem | undefined {
  if (name === "") return { field: "name", message: "give it a name" };
  try {
    endpointFor(name, locations);
  } catch (error) {
    return { field: "name", message: messageOf(error) };
  }
  if (host === "" || /\s/.test(host) || host.startsWith("-"))
    return { field: "host", message: "give the address of the game" };
  try {
    parsePort(port);
  } catch (error) {
    return { field: "port", message: messageOf(error) };
  }
  return undefined;
}

/**
 * Connect to a game in the background. The kernel is not a child of this
 * process, because "ske start" launches it and then ends. Rejects if there is
 * no connection, or with Cancelled.
 */
export async function startNewSession(
  { name, host, port }: NewSession,
  locations: Locations,
  signal: AbortSignal,
): Promise<void> {
  await launch(
    ["start", name, host, port, "--detached", `--history=${locations.history}`],
    { signal, isRelay: true },
  );
}

/**
 * Start a game from the configuration file, which "ske start" reads again.
 * Rejects if there is no connection, or with Cancelled.
 */
export async function startGame(
  name: string,
  locations: Locations,
  signal: AbortSignal,
): Promise<void> {
  await launch(
    ["start", name, "--detached", `--history=${locations.history}`],
    { signal, isRelay: true },
  );
}

/** How the TUI starts and finds sessions by name, to reconnect. */
export function sessionLinks(locations: Locations) {
  return {
    start: (name: string, host: string, port: number, signal: AbortSignal) =>
      startNewSession({ name, host, port: String(port) }, locations, signal),
    connect: (name: string) =>
      KernelClient.connect(endpointFor(name, locations).socket),
    game: async (name: string) => {
      const { games } = await loadConfig(locations, systemFiles);
      const game = games.get(name);
      return game === undefined
        ? undefined
        : { host: game.host, port: game.port };
    },
  };
}

/**
 * Start a game that is not running, and connect to it. If another client
 * starts it first, connect to that session instead. Its hello has been read.
 */
export async function startAndConnect(
  game: { readonly name: string; readonly host: string; readonly port: number },
  locations: Locations,
  signal: AbortSignal,
): Promise<KernelClient> {
  const links = sessionLinks(locations);
  const { client } = await reconnect({
    // No session has ended, so any that answers is the one to join.
    previous: "",
    signal,
    start: (stopping) => links.start(game.name, game.host, game.port, stopping),
    connect: () => links.connect(game.name),
  });
  return client;
}
