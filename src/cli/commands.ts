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
import type { StoredSession } from "../storage/store.ts";
import { parsePort, UsageError, type Options } from "./arguments.ts";
import { KernelClient } from "./kernel-client.ts";
import { Renderer } from "./render.ts";

const stopMilliseconds = 10_000;
const defaultLast = 20;

export interface Context {
  readonly words: readonly string[];
  readonly options: Options;
  readonly locations: Locations;
  readonly output: Output;
  /** Show unfinished lines as they grow. */
  readonly terminal: boolean;
  readonly color: boolean;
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

export async function stop(context: Context): Promise<void> {
  const [name = ""] = take(context, "NAME");
  const client = await connect(name, context.locations);
  const { pid } = await statusOf(client);
  tjs.kill(pid, "SIGTERM");
  // The kernel disconnects its clients last, when all is saved.
  const ended = async () => {
    while ((await client.next()) !== undefined);
  };
  await withDeadline(ended(), stopMilliseconds, `stopping "${name}"`);
  client.close();
  await context.output.write(`stopped "${name}"\n`);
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
    ["clients", `${status.clients}`],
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

/** The session IDs of the kernels that are running now. */
async function runningSessions(locations: Locations): Promise<Set<string>> {
  const running = new Set<string>();
  for (const file of await systemFiles.list(locations.runtime)) {
    if (!file.endsWith(".sock")) continue;
    const client = await KernelClient.connect(
      `${locations.runtime}/${file}`,
    ).catch(() => undefined);
    if (client === undefined) continue;
    const hello = await withDeadline(
      client.expect("hello"),
      1_000,
      "greeting",
    ).catch(() => undefined);
    if (hello !== undefined) running.add(hello.session);
    client.close();
  }
  return running;
}

export async function list(context: Context): Promise<void> {
  take(context, "");
  const store = new JsonlStore(systemFiles, context.locations.history);
  const running = await runningSessions(context.locations);
  const sessions: StoredSession[] = await store.sessions();
  for (const session of sessions) {
    const isRunning = running.has(session.id);
    if (context.options.json)
      await printJson(context, { ...session, running: isRunning });
    else
      await context.output.write(
        `${session.id}  ${session.started ?? "unknown start         "}  ${session.name ?? "?"}${isRunning ? "  (running)" : ""}\n`,
      );
  }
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
  const { latest } = await client.expect("hello");
  await client.request("subscribe", {
    after: after ?? Math.max(0, latest - last),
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

export async function replay(context: Context): Promise<void> {
  const [session = ""] = take(context, "SESSION");
  const store = new JsonlStore(systemFiles, context.locations.history);
  if (!(await store.has(session)))
    throw new Error(`no saved session ${session}`);
  const print = printer(context);
  for await (const item of store.read(session, context.options.after ?? 0))
    await print(item.type === "gap" ? item : { ...item, replay: true });
}
