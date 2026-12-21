import {
  builtInWindow,
  configPath,
  loadConfig,
  type Config,
  type Game,
  type WindowSetting,
} from "../config/games.ts";
import { endpointFor } from "../kernel/endpoint.ts";
import { serve as serveKernel } from "../kernel/serve.ts";
import { withDeadline } from "../runtime/deadline.ts";
import { codeOf, messageOf } from "../runtime/errors.ts";
import { systemFiles } from "../runtime/files.ts";
import { Cancelled, launch, reportStartup } from "../runtime/launch.ts";
import type { Locations } from "../runtime/locations.ts";
import type { Output } from "../runtime/output.ts";
import {
  encodeMessage,
  eventKinds,
  type Message,
  type Status,
} from "../service/messages.ts";
import { JsonlStore } from "../storage/jsonl.ts";
import type {
  HistoryItem,
  HistoryStore,
  SessionClaim,
  StoredSession,
} from "../storage/store.ts";
import { parsePort, UsageError, type Options } from "./arguments.ts";
import {
  connect,
  describeKernel,
  inspectAll,
  isInUse,
  statusOf,
} from "./kernels.ts";
import { isCommandName } from "./command-names.ts";
import { formatInspection, summarizeHistory } from "./inspect.ts";
import { Interrupted } from "./interrupted.ts";
import { KernelClient, KernelError } from "./kernel-client.ts";
import {
  checkNewSession,
  sessionLinks,
  startAndConnect,
  startGame,
  startNewSession,
} from "./new-session.ts";
import { play as playSession } from "./play.ts";
import { bridgePort, runBridge } from "../bridge/bridge.ts";
import { chooseSessions } from "./prune.ts";
import { describeUnsaved, readableKinds, Renderer } from "./render.ts";
import { matchingIds, shortId } from "./session-ids.ts";
import { describeSize } from "./size.ts";

const stopMilliseconds = 10_000;
const defaultLast = 20;
/** With a whole screen, there is room to scroll back. */
const defaultScreenLast = 1_000;

export interface Context {
  readonly words: readonly string[];
  readonly options: Options;
  readonly locations: Locations;
  readonly output: Output;
  /** Show unfinished lines as they grow. */
  readonly terminal: boolean;
  readonly color: boolean;
  /** Whether a client can take over the whole terminal. */
  readonly canFillScreen: boolean;
}

/** Check the words after the command, such as "NAME HOST PORT". */
function take(context: Context, usage: string): string[] {
  const names = usage.split(" ").filter((it) => it !== "");
  if (context.words.length !== names.length)
    throw new UsageError(
      usage === "" ? "this command takes no arguments" : `expected ${usage}`,
    );
  return [...context.words];
}

const printJson = (context: Context, value: unknown) =>
  context.output.write(`${JSON.stringify(value)}\n`);

/** What --size and --follow change in a window setting from the file. */
function windowFor(options: Options, file: WindowSetting): WindowSetting {
  const { size, follow } = options;
  if (size === undefined && follow === undefined) return file;
  const { columns, rows } = size ?? file;
  return { follow: follow ?? false, columns, rows };
}

/**
 * The window of `[defaults]`, for a game given in full. That needs nothing
 * else from the file, so a file that cannot be read only earns a warning.
 */
async function defaultWindow(locations: Locations): Promise<WindowSetting> {
  try {
    return (await loadConfig(locations, systemFiles)).window;
  } catch (error) {
    const { columns, rows } = builtInWindow;
    console.error(
      `ske: ${messageOf(error)}. The game is told ${columns}x${rows}`,
    );
    return builtInWindow;
  }
}

/** The game to start: given in full, or by its name in the configuration file. */
async function gameFor(context: Context): Promise<{
  readonly name: string;
  readonly host: string;
  readonly port: string;
  readonly window: WindowSetting;
}> {
  const { words, locations, options } = context;
  if (words.length === 3) {
    const [name = "", host = "", port = ""] = words;
    parsePort(port);
    // A size on the command line needs no file.
    const window =
      options.size === undefined
        ? await defaultWindow(locations)
        : builtInWindow;
    return { name, host, port, window: windowFor(options, window) };
  }
  if (words.length !== 1)
    throw new UsageError("expected NAME, or NAME HOST PORT");
  const [name = ""] = words;
  const config = await loadConfig(locations, systemFiles);
  reportClashes(config);
  const { games } = config;
  const game = games.get(name);
  if (game === undefined)
    throw new Error(
      `"${name}" is not a game in ${configPath(locations)}. Add it there, or give its host and port: ske start ${name} HOST PORT`,
    );
  return {
    name,
    host: game.host,
    port: String(game.port),
    window: windowFor(options, game.window),
  };
}

export async function start(context: Context): Promise<void> {
  const { options, locations, output } = context;
  try {
    const { name, host, port, window } = await gameFor(context);
    endpointFor(name, locations);
    const stopping = new AbortController();
    // Whoever gives up now should not find the session running later.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
      tjs.addSignalListener(signal, () => {
        stopping.abort();
      });
    const ready = await launch(
      [
        "serve",
        name,
        host,
        port,
        `--size=${window.columns}x${window.rows}`,
        ...(window.follow ? ["--follow"] : []),
        "--detached",
        `--history=${locations.history}`,
      ],
      { signal: stopping.signal },
    );
    if (options.detached) await reportStartup({ ready });
    else if (options.json) await printJson(context, ready);
    else
      await output.write(
        `started "${name}", session ${String(ready["session"])}\n`,
      );
  } catch (error) {
    if (options.detached)
      await reportStartup({ failed: messageOf(error), code: codeOf(error) });
    throw error;
  }
}

/** Choose a running session or start one, and play it. */
export async function home({ locations, color }: Context): Promise<void> {
  const { openScreen } = await import("../tui/screen.ts");
  const { chooseSession } = await import("../tui/start-screen.ts");
  const { showSession } = await import("../tui/session-screen.ts");
  const screen = openScreen();
  const client = await chooseSession({
    screen,
    sessions: async () => {
      const kernels = await inspectAll(locations);
      for (const { client } of kernels) client.close();
      return kernels.filter(isInUse).map((kernel) => ({
        name: kernel.name,
        description: describeKernel(kernel),
      }));
    },
    games: async () => {
      const { games } = await loadConfig(locations, systemFiles);
      return {
        games: [...games.values()].map(({ name, host, port }) => ({
          name,
          description: `${name}  ${host}:${port}`,
        })),
      };
    },
    startGame: (name, signal) => startGame(name, locations, signal),
    check: (session) => checkNewSession(session, locations),
    start: (session, signal) => startNewSession(session, locations, signal),
    connect: (name) => connect(name, locations),
  });
  if (client === undefined) return;
  await showSession({
    screen,
    client,
    links: sessionLinks(locations),
    color,
    takeover: false,
    last: defaultScreenLast,
  });
}

export async function serve(context: Context): Promise<void> {
  try {
    const [name = "", host = "", port = ""] = take(context, "NAME HOST PORT");
    await serveKernel(
      {
        name,
        host,
        port: parsePort(port),
        window: {
          follow: context.options.follow ?? false,
          ...(context.options.size ?? builtInWindow),
        },
        locations: context.locations,
        detached: context.options.detached ?? false,
      },
      (ready) => reportStartup({ ready }),
    );
  } catch (error) {
    if (context.options.detached)
      await reportStartup({
        failed: messageOf(error),
        code: codeOf(error),
      });
    throw error;
  }
}

/**
 * Stop a kernel, and wait until it has saved and said goodbye. Returns what to
 * tell the user.
 */
async function stopKernel(
  name: string,
  client: KernelClient,
  pid: number,
): Promise<string> {
  tjs.kill(pid, "SIGTERM");
  // The kernel disconnects its clients last, when all is saved.
  const ended = async () => {
    let unsaved: number | undefined;
    for (;;) {
      const message = await client.next();
      if (message === undefined) return unsaved;
      if (message.type === "bye") ({ unsaved } = message);
    }
  };
  const unsaved = await withDeadline(
    ended(),
    stopMilliseconds,
    `stopping "${name}"`,
  );
  return `stopped "${name}"${describeUnsaved(unsaved)}\n`;
}

export async function stop(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const client = await connect(name, context.locations);
  const { pid } = await statusOf(client);
  const result = await stopKernel(name, client, pid);
  client.close();
  await context.output.write(result);
}

/** Stop every kernel. Unless forced, stop none if any is in use. */
export async function shutdown(context: Context): Promise<void> {
  take(context, "");
  const { locations, options, output } = context;
  const kernels = await inspectAll(locations);
  try {
    const inUse = kernels.filter(isInUse);
    if (inUse.length > 0 && !options.force)
      throw new Error(
        [
          "not shutting down, because these sessions are running:",
          ...inUse.map((kernel) => `  ${describeKernel(kernel)}`),
          "Use --force to disconnect and stop them all.",
        ].join("\n"),
      );
    if (kernels.length === 0) await output.write("nothing is running\n");
    const failures = await Promise.all(
      kernels.map(async ({ name, client, status, problem }) => {
        try {
          if (status === undefined) throw new Error(problem);
          await output.write(await stopKernel(name, client, status.pid));
          return [];
        } catch (error) {
          return [`  ${name}  ${messageOf(error)}`];
        }
      }),
    );
    if (failures.flat().length > 0)
      throw new Error(["could not stop:", ...failures.flat()].join("\n"));
  } finally {
    for (const { client } of kernels) client.close();
  }
}

function describeStatus(status: Status): string {
  const { connection, host, port, recording } = status;
  const closed =
    connection.name === "closed" ? ` (${connection.cause.kind})` : "";
  const saving =
    recording.state === "recording"
      ? `saved to event ${status.written}`
      : `NOT being saved: ${recording.reason ?? "unknown"}`;
  const lost = recording.lost > 0 ? `, ${recording.lost} events lost` : "";
  const rows = [
    ["name", status.name],
    ["session", status.session],
    ["process", `${status.pid}, since ${status.started}`],
    ["server", `${host}:${port}, ${connection.name}${closed}`],
    ["events", `${status.latest}`],
    ["history", `${saving}${lost}`],
    [
      "clients",
      `${status.clients}${status.controlled ? ", one of them in control" : ""}`,
    ],
  ];
  const roster = status.connected.map(
    ({ number, name, controlling }) =>
      `         client ${number}${name === undefined ? "" : `  ${name}`}${controlling ? " (in control)" : ""}\n`,
  );
  return rows
    .map(([label = "", value = ""]) => `${label.padEnd(8)} ${value}\n`)
    .concat(roster)
    .join("");
}

export async function status(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const client = await connect(name, context.locations);
  const found = await statusOf(client);
  client.close();
  if (context.options.json) await printJson(context, found);
  else await context.output.write(describeStatus(found));
}

/** The IDs of sessions with a connection. A process alone does not count. */
async function currentSessions(locations: Locations): Promise<Set<string>> {
  const kernels = await inspectAll(locations);
  for (const { client } of kernels) client.close();
  return new Set(
    kernels
      .filter(isInUse)
      .flatMap(({ status }) => (status === undefined ? [] : [status.session])),
  );
}

export async function list(context: Context): Promise<void> {
  take(context, "");
  const { all, history } = context.options;
  if (all) await listSaved(context);
  else if (history !== undefined)
    throw new UsageError("list --history needs --all");
  else await listCurrent(context);
}

/** Sessions that are connected to a game, or connecting. */
async function listCurrent(context: Context): Promise<void> {
  const { locations, options, output } = context;
  const found = await inspectAll(locations);
  for (const { client } of found) client.close();
  const kernels = found.filter(isInUse);
  for (const kernel of kernels) {
    const { name, status, problem } = kernel;
    if (!options.json)
      await output.write(
        status === undefined
          ? `${name}  ${problem ?? ""}\n`
          : `${status.session}  ${status.started}  ${name}  ${status.host}:${status.port}  ${status.connection.name}\n`,
      );
    else
      await printJson(context, {
        name,
        running: true,
        ...(status === undefined
          ? { problem }
          : {
              id: status.session,
              started: status.started,
              host: status.host,
              port: status.port,
              connection: status.connection.name,
            }),
      });
  }
  if (kernels.length === 0 && !options.json)
    await output.write("no current sessions\n");
}

const describeSaved = ({ id, started, name }: StoredSession, bytes: number) =>
  `${shortId(id)}  ${(started ?? "unknown start").padEnd(24)}  ${describeSize(bytes).padStart(6)}  ${name ?? "?"}`;

const describeTotal = (count: number, bytes: number) =>
  `${count} ${count === 1 ? "session" : "sessions"}, ${describeSize(bytes)}`;

/** Every session in the history. */
async function listSaved(context: Context): Promise<void> {
  const { locations, options, output } = context;
  const store = new JsonlStore(systemFiles, locations.history);
  const running = await currentSessions(locations);
  let count = 0;
  let total = 0;
  for (const session of await store.sessions()) {
    const isRunning = running.has(session.id);
    const bytes = await store.size(session.id);
    count++;
    total += bytes;
    if (options.json)
      await printJson(context, { ...session, bytes, running: isRunning });
    else
      await output.write(
        `${describeSaved(session, bytes)}${isRunning ? "  (running)" : ""}\n`,
      );
  }
  if (count > 0 && !options.json)
    await output.write(`${describeTotal(count, total)}\n`);
}

/**
 * Find the saved session that was asked for, by its ID or the end of it.
 * Returns undefined if there is none, and rejects if there are several.
 */
async function findSession(
  store: HistoryStore,
  text: string,
): Promise<string | undefined> {
  if (await store.has(text)) return text;
  const sessions = await store.sessions();
  const ids = matchingIds(
    text,
    sessions.map(({ id }) => id),
  );
  if (ids.length > 1)
    throw new Error(
      [
        "matches several sessions. Give more of the end of the ID, or all of it:",
        ...sessions
          .filter(({ id }) => ids.includes(id))
          .map(
            ({ id, started, name }) =>
              `    ${id}  ${started ?? "unknown start"}  ${name ?? "?"}`,
          ),
      ].join("\n"),
    );
  return ids[0];
}

/** Delete saved sessions. Unless all of them can be, delete none. */
export async function remove(context: Context): Promise<void> {
  const { words, locations, output } = context;
  if (words.length === 0) throw new UsageError("expected SESSION...");
  const store = new JsonlStore(systemFiles, locations.history);
  const claims = new Map<string, SessionClaim>();
  const problems: string[] = [];
  try {
    for (const word of new Set(words)) {
      let id: string | undefined;
      try {
        id = await findSession(store, word);
      } catch (error) {
        problems.push(`  ${word}  ${messageOf(error)}`);
        continue;
      }
      // The same session may be given in two ways.
      if (id !== undefined && claims.has(id)) continue;
      const claim = id === undefined ? "unknown" : await store.claim(id);
      if (id === undefined || claim === "unknown")
        problems.push(`  ${word}  no such session`);
      else if (claim === "in-use")
        problems.push(`  ${word}  it is being recorded or removed`);
      else claims.set(id, claim);
    }
    if (problems.length > 0)
      throw new Error(["nothing was removed:", ...problems].join("\n"));
    for (const [id, claim] of claims) {
      const bytes = await store.size(id);
      try {
        await claim.remove();
      } catch (error) {
        problems.push(`  ${id}  ${messageOf(error)}`);
        continue;
      }
      await output.write(`removed ${shortId(id)}, ${describeSize(bytes)}\n`);
    }
    if (problems.length > 0)
      throw new Error(["could not remove:", ...problems].join("\n"));
  } finally {
    for (const claim of claims.values()) claim.release();
  }
}

/** List the saved sessions that a rule chooses, and delete them if asked to. */
export async function prune(context: Context): Promise<void> {
  take(context, "");
  const { locations, options, output } = context;
  const { "older-than": olderThan, keep } = options;
  if (olderThan === undefined && keep === undefined)
    throw new UsageError(
      "say which sessions to choose, with --older-than 90d, --keep 1G or both",
    );
  const store = new JsonlStore(systemFiles, locations.history);
  const sessions = [];
  for (const session of await store.sessions()) {
    // Hold one claim at a time. There may be more sessions than a process can
    // have open files.
    const claim = await store.claim(session.id);
    if (claim === "unknown") continue;
    if (claim !== "in-use") claim.release();
    const bytes = await store.size(session.id);
    sessions.push({ ...session, bytes, inUse: claim === "in-use" });
  }
  const { chosen, remaining } = chooseSessions(
    sessions,
    {
      ...(olderThan !== undefined && { olderThan }),
      ...(keep !== undefined && { keep }),
    },
    Date.now(),
  );

  const problems: string[] = [];
  let count = 0;
  let total = 0;
  for (const session of chosen) {
    const { id, bytes } = session;
    if (options.delete)
      try {
        const claim = await store.claim(id);
        // Another command may have deleted it first.
        if (claim === "unknown") continue;
        if (claim === "in-use") throw new Error("it is being removed");
        await claim.remove();
      } catch (error) {
        problems.push(`  ${id}  ${messageOf(error)}`);
        continue;
      }
    count++;
    total += bytes;
    await output.write(
      `${options.delete ? "deleted " : ""}${describeSaved(session, bytes)}\n`,
    );
  }
  if (count > 0)
    await output.write(
      options.delete
        ? `${describeTotal(count, total)} deleted\n`
        : `${describeTotal(count, total)}. Nothing was deleted. Add --delete to delete ${count === 1 ? "it" : "them"}.\n`,
    );
  else if (problems.length === 0) await output.write("nothing to delete\n");
  if (keep !== undefined && remaining > keep)
    await output.write(
      `Sessions being recorded are never deleted, so ${describeSize(remaining)} ${options.delete ? "remains" : "would remain"}.\n`,
    );
  if (problems.length > 0)
    throw new Error(["could not delete:", ...problems].join("\n"));
}

/** Where the output goes: as the kernel sends it, or made readable. */
function printer({ options, output, terminal, color }: Context) {
  const renderer = new Renderer({ unfinished: terminal, color });
  return async (message: Message) => {
    const text = options.json
      ? encodeMessage(message)
      : renderer.render(message);
    if (text !== "") await output.write(text);
  };
}

export async function tail(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const { after, last = defaultLast } = context.options;
  if (after !== undefined && context.options.last !== undefined)
    throw new UsageError("use --after or --last, not both");
  const client = await connect(name, context.locations);
  try {
    await client.identify("ske tail");
    await client.request("subscribe", {
      ...(after === undefined ? { last } : { after }),
      kinds: context.options.json
        ? eventKinds.filter((kind) => kind !== "client")
        : readableKinds,
    });
    await client.expect("subscribed");
    const print = printer(context);
    for (;;) {
      const message = await client.next();
      if (message === undefined)
        throw new Error("the kernel disconnected without saying goodbye");
      await print(message);
      if (message.type === "bye") break;
    }
  } finally {
    client.close();
  }
}

/** Serve a running session to MUD clients over Telnet. */
export async function bridge(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const { options, locations, output } = context;
  // The session must be running before the bridge listens.
  const first = await connect(name, locations);
  let isFirst = true;
  const stopping = new AbortController();
  let interruption: Interrupted | undefined;
  const listeners = (
    [
      ["SIGHUP", 1],
      ["SIGINT", 2],
      ["SIGTERM", 15],
    ] as const
  ).map(([signal, number]) => {
    const listener = () => {
      interruption ??= new Interrupted(signal, number);
      stopping.abort();
    };
    tjs.addSignalListener(signal, listener);
    return [signal, listener] as const;
  });
  try {
    await runBridge({
      name,
      port: bridgePort,
      connect: async () => {
        if (!isFirst) return connect(name, locations);
        isFirst = false;
        return first;
      },
      takeover: options.take ?? false,
      last: options.last ?? defaultLast,
      listening: (address, port) =>
        output.write(
          `ske: MUD clients can play "${name}" at ${address} port ${port}\n`,
        ),
      signal: stopping.signal,
    });
    if (interruption === undefined)
      await output.write(`ske: the session "${name}" has ended\n`);
  } finally {
    first.close();
    for (const [signal, listener] of listeners)
      tjs.removeSignalListener(signal, listener);
  }
  if (interruption !== undefined) throw interruption;
}

/** NAME is neither running nor a game in the configuration file. */
export class NoSuchSession extends Error {
  override name = "NoSuchSession";
  /** The configuration file that was looked in. */
  readonly path: string;

  constructor(name: string, path: string) {
    super(`"${name}" is not running, and is not a game in ${path}`);
    this.path = path;
  }
}

/** Say, once, which games can be reached only with "ske play". */
function reportClashes(config: Config): void {
  for (const name of config.games.keys())
    if (isCommandName(name))
      console.error(
        `ske: the game "${name}" has the name of a command. Play it with "ske play ${name}"`,
      );
}

/** The game to start, if NAME is not running. Undefined if it is. */
async function gameToStart(
  name: string,
  locations: Locations,
): Promise<{ client: KernelClient } | { game: Game }> {
  const client = await KernelClient.connect(
    endpointFor(name, locations).socket,
  );
  if (client !== undefined) return { client };
  const config = await loadConfig(locations, systemFiles);
  reportClashes(config);
  const game = config.games.get(name);
  if (game === undefined) throw new NoSuchSession(name, configPath(locations));
  return { game };
}

/** Start a game for plain play. A signal cancels it and leaves nothing running. */
async function startForPlain(
  game: Game,
  locations: Locations,
): Promise<KernelClient> {
  const stopping = new AbortController();
  let interruption: Interrupted | undefined;
  const listeners = (
    [
      ["SIGHUP", 1],
      ["SIGINT", 2],
      ["SIGTERM", 15],
    ] as const
  ).map(([signal, number]) => {
    const listener = () => {
      interruption ??= new Interrupted(signal, number);
      stopping.abort();
    };
    tjs.addSignalListener(signal, listener);
    return [signal, listener] as const;
  });
  try {
    return await startAndConnect(game, locations, stopping.signal);
  } catch (error) {
    if (error instanceof Cancelled && interruption !== undefined)
      throw interruption;
    throw error;
  } finally {
    for (const [signal, listener] of listeners)
      tjs.removeSignalListener(signal, listener);
  }
}

export async function play(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const { output, terminal, color, options, locations } = context;
  const takeover = options.take ?? false;
  const found = await gameToStart(name, locations);
  if (context.canFillScreen && !options.plain) {
    const { openScreen } = await import("../tui/screen.ts");
    const { showSession, startSession } =
      await import("../tui/session-screen.ts");
    const shown = {
      screen: openScreen(),
      links: sessionLinks(locations),
      color,
      takeover,
      last: options.last ?? defaultScreenLast,
    };
    if ("client" in found)
      await showSession({ ...shown, client: found.client });
    else await startSession({ ...shown, ...found.game });
    return;
  }
  const { stdin } = tjs;
  const isStarted = "game" in found;
  await playSession({
    client: isStarted
      ? await startForPlain(found.game, locations)
      : found.client,
    isGreeted: isStarted,
    renderer: new Renderer({ unfinished: terminal, color }),
    print: (text) => output.write(text),
    input: stdin,
    setRaw: stdin.isTerminal
      ? (isRaw) => {
          stdin.setRawMode(isRaw);
        }
      : undefined,
    takeover,
    last: options.last ?? defaultLast,
  });
}

export async function send(context: Context): Promise<void> {
  const [name = "", text = ""] = take(context, "NAME TEXT");
  const client = await connect(name, context.locations);
  try {
    await client.identify("ske send");
    await client.request("acquire", { takeover: context.options.take });
    const { grant } = await client.expect("acquired");
    await client.request("send", { id: crypto.randomUUID(), grant, text });
    const { outcome } = await client.expect("settled");
    if (outcome !== "written")
      throw new Error(
        outcome === "discarded"
          ? "the command was not sent"
          : "the connection ended, and the command may not have been sent",
      );
  } catch (error) {
    if (error instanceof KernelError && error.code === "control-held")
      throw new Error("another client has control. Use --take to take it", {
        cause: error,
      });
    throw error;
  } finally {
    client.close();
  }
}

/** Disconnect from the game, which ends the session. */
export async function disconnect(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const client = await connect(name, context.locations);
  try {
    await client.identify("ske disconnect");
    const { generation } = await statusOf(client);
    await client.request("subscribe", { kinds: ["connection"] });
    await client.request("disconnect", { generation });
    const print = printer(context);
    const finish = async () => {
      for (;;) {
        const message = await client.next();
        if (message === undefined) return;
        await print(message);
      }
    };
    await withDeadline(finish(), stopMilliseconds, `disconnecting "${name}"`);
  } finally {
    client.close();
  }
}

async function savedHistory(context: Context) {
  const [text = ""] = take(context, "SESSION");
  const store = new JsonlStore(systemFiles, context.locations.history);
  const session = await findSession(store, text).catch((error: unknown) => {
    throw new Error(`${text} ${messageOf(error)}`, { cause: error });
  });
  if (session === undefined) throw new Error(`no saved session ${text}`);
  return { store, session };
}

export async function inspect(context: Context): Promise<void> {
  const { store, session } = await savedHistory(context);
  const report = await summarizeHistory(session, store.read(session, 0));
  const storedBytes = await store.size(session);
  const result = { ...report, storage: { ...report.storage, storedBytes } };
  if (context.options.json) await printJson(context, result);
  else await context.output.write(formatInspection(result));
}

export async function replay(context: Context): Promise<void> {
  const { store, session } = await savedHistory(context);
  const print = printer(context);
  let last: HistoryItem | undefined;
  for await (const item of store.read(session, context.options.after ?? 0)) {
    await print(item.type === "gap" ? item : { ...item, replay: true });
    if (item.type !== "event" || item.event.kind !== "client") last = item;
  }
  // Client departures can follow the connection's close. Without the close,
  // the session is still running, or its end was lost to a crash or full disk.
  if (
    last?.type === "event" &&
    !(last.event.kind === "connection" && last.event.state === "closed") &&
    !context.options.json
  )
    await context.output.write(
      "-- the saved history ends here, before the session did\n",
    );
}
