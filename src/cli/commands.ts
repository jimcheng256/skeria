import { endpointFor } from "../kernel/endpoint.ts";
import { serve as serveKernel } from "../kernel/serve.ts";
import { withDeadline } from "../runtime/deadline.ts";
import { messageOf } from "../runtime/errors.ts";
import { systemFiles } from "../runtime/files.ts";
import { launch, reportStartup } from "../runtime/launch.ts";
import type { Locations } from "../runtime/locations.ts";
import type { Output } from "../runtime/output.ts";
import {
  encodeMessage,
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
import { KernelClient, KernelError } from "./kernel-client.ts";
import { play as playSession } from "./play.ts";
import { chooseSessions } from "./prune.ts";
import { describeUnsaved, readableKinds, Renderer } from "./render.ts";
import { matchingIds, shortId } from "./session-ids.ts";
import { describeSize } from "./size.ts";

const stopMilliseconds = 10_000;
const answerMilliseconds = 2_000;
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

async function connect(name: string, locations: Locations) {
  const client = await KernelClient.connect(
    endpointFor(name, locations).socket,
  );
  if (client === undefined) throw new Error(`"${name}" is not running`);
  return client;
}

async function statusOf(client: KernelClient): Promise<Status> {
  await client.request("status");
  return (await client.expect("status")).status;
}

export async function start(context: Context): Promise<void> {
  const [name = "", host = "", port = ""] = take(context, "NAME HOST PORT");
  parsePort(port);
  endpointFor(name, context.locations);
  const ready = await launch([
    "serve",
    name,
    host,
    port,
    "--detached",
    `--history=${context.locations.history}`,
  ]);
  if (context.options.json) await printJson(context, ready);
  else
    await context.output.write(
      `started "${name}", session ${String(ready["session"])}\n`,
    );
}

export async function serve(context: Context): Promise<void> {
  try {
    const [name = "", host = "", port = ""] = take(context, "NAME HOST PORT");
    await serveKernel(
      {
        name,
        host,
        port: parsePort(port),
        locations: context.locations,
        detached: context.options.detached ?? false,
      },
      (ready) => reportStartup({ ready }),
    );
  } catch (error) {
    if (context.options.detached)
      await reportStartup({
        failed: messageOf(error),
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
          ...inUse.map(describeKernel),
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

interface RunningKernel {
  readonly name: string;
  readonly client: KernelClient;
  /** Absent if it did not answer. `problem` then says why. */
  readonly status?: Status;
  readonly problem?: string;
}

/** Every running kernel, by name. The caller closes the clients. */
async function inspectAll(locations: Locations): Promise<RunningKernel[]> {
  const names = (await kernelNames(locations)).sort();
  const found = await Promise.all(
    names.map((name) => inspect(name, locations)),
  );
  return found.filter((kernel) => kernel !== undefined);
}

/** False once the connection has ended, when the kernel is about to stop. */
const isInUse = ({ status }: RunningKernel) =>
  status === undefined || !["idle", "closed"].includes(status.connection.name);

/** Returns undefined if no kernel with this name is running. */
async function inspect(
  name: string,
  locations: Locations,
): Promise<RunningKernel | undefined> {
  const client = await KernelClient.connect(
    endpointFor(name, locations).socket,
  );
  if (client === undefined) return undefined;
  try {
    const status = await withDeadline(
      statusOf(client),
      answerMilliseconds,
      "its answer",
    );
    return { name, client, status };
  } catch (error) {
    return { name, client, problem: `no status: ${messageOf(error)}` };
  }
}

function describeKernel({ name, status, problem }: RunningKernel): string {
  if (status === undefined) return `  ${name}  ${problem ?? ""}`;
  const { host, port, connection, clients } = status;
  // This command is a client, too.
  const others = clients - 1;
  return `  ${name}  ${host}:${port}  ${connection.name}, ${others} ${others === 1 ? "client" : "clients"}`;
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
  return rows
    .map(([label = "", value = ""]) => `${label.padEnd(8)} ${value}\n`)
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

/** The names of kernels that may be running. A crash leaves its name behind. */
async function kernelNames({ runtime }: Locations): Promise<string[]> {
  const files = await systemFiles.list(runtime);
  return files.flatMap((file) =>
    file.endsWith(".sock") ? [file.slice(0, -".sock".length)] : [],
  );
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
  await client.request("subscribe", {
    ...(after === undefined ? { last } : { after }),
    ...(!context.options.json && { kinds: readableKinds }),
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
  client.close();
}

export async function play(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const { output, terminal, color, options } = context;
  const takeover = options.take ?? false;
  if (context.canFillScreen && !options.plain) {
    const client = await connect(name, context.locations);
    const { showSession } = await import("../tui/session-screen.ts");
    await showSession({
      client,
      color,
      takeover,
      last: options.last ?? defaultScreenLast,
    });
    return;
  }
  const { stdin } = tjs;
  await playSession({
    client: await connect(name, context.locations),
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
  client.close();
}

export async function replay(context: Context): Promise<void> {
  const [text = ""] = take(context, "SESSION");
  const store = new JsonlStore(systemFiles, context.locations.history);
  const session = await findSession(store, text).catch((error: unknown) => {
    throw new Error(`${text} ${messageOf(error)}`, { cause: error });
  });
  if (session === undefined) throw new Error(`no saved session ${text}`);
  const print = printer(context);
  let last: HistoryItem | undefined;
  for await (const item of store.read(session, context.options.after ?? 0)) {
    await print(item.type === "gap" ? item : { ...item, replay: true });
    last = item;
  }
  // The last event of a session is that its connection closed. Without it, the
  // session is still running, or its end was lost to a crash or a full disk.
  if (
    last?.type === "event" &&
    !(last.event.kind === "connection" && last.event.state === "closed") &&
    !context.options.json
  )
    await context.output.write(
      "-- the saved history ends here, before the session did\n",
    );
}
