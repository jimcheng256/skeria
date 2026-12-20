/*
 * Measures the built program against the targets in .ai/architecture.md.
 * Run it with "npm run measure" on an otherwise quiet computer. It takes a few
 * minutes. This one process is the game and the clients, so it has one clock.
 */
import { execFile } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { ske, world } from "./world.ts";

const runs = 5;
const filler = "x".repeat(90);

const cleanups: (() => unknown)[] = [];
const scope = {
  after: (action: () => unknown) => {
    cleanups.push(action);
  },
} as Parameters<typeof world>[0];

type World = Awaited<ReturnType<typeof world>>;

const memory = (pid: number) =>
  new Promise<number>((done) => {
    execFile("/bin/ps", ["-o", "rss=", "-p", `${pid}`], (_error, text) => {
      done(Number(text) / 1024);
    });
  });

/** The most memory used, in MB, sampled until the work is done. */
async function peak(pid: number, work: Promise<unknown>): Promise<number> {
  let most = 0;
  for (;;) {
    most = Math.max(most, await memory(pid));
    const isDone = work.then(() => true);
    if (await Promise.race([isDone, sleep(500, false)])) return most;
  }
}

function client(root: string): Socket {
  const socket = createConnection(join(root, "run/skeria/demo.sock"));
  socket.on("error", () => undefined);
  cleanups.push(() => socket.destroy());
  return socket;
}

const request = (socket: Socket, fields: object) =>
  socket.write(`${JSON.stringify({ v: 1, id: "a", ...fields })}\n`);

/** Connect a client that asks for everything and then never reads. */
function suspended(root: string): void {
  const socket = client(root);
  socket.pause();
  request(socket, { op: "subscribe", after: 0 });
}

async function settled({ status }: World, events: number): Promise<void> {
  for (;;) {
    const { latest, written } = await status();
    if (latest >= events && written >= latest) return;
    await sleep(50);
  }
}

/** Send lines in bulk, as fast as the kernel takes them. */
async function flood(game: Socket, lines: number): Promise<void> {
  for (let sent = 0; sent < lines; sent += 1_000) {
    const batch = `${filler} line\r\n`.repeat(1_000);
    if (!game.write(batch))
      await new Promise((resolve) => game.once("drain", resolve));
  }
}

const percentile = (values: number[], part: number) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length * part)] ??
  Number.NaN;

interface Latency {
  /** Milliseconds from the game's write to each client's event. */
  toClient: number[];
  /** Milliseconds from a client's request to the game. */
  toGame: number[];
  megabytes: number;
}

async function latency(hasSuspended: boolean): Promise<Latency> {
  const it = await world(scope);
  const { pid } = await it.start();
  const game = await it.connection();
  game.setNoDelay(true);
  const sentAt = new Map<string, number>();
  const toClient: number[] = [];
  const toGame: number[] = [];
  createInterface({ input: game }).on("line", (line) => {
    toGame.push(performance.now() - (sentAt.get(line) ?? Number.NaN));
  });
  if (hasSuspended) {
    suspended(it.root);
    // Enough to fill every buffer on the way to it.
    await flood(game, 50_000);
    await settled(it, 50_000);
  }
  const clients = [client(it.root), client(it.root)];
  for (const socket of clients) {
    request(socket, { op: "subscribe", kinds: ["line"] });
    createInterface({ input: socket }).on("line", (line) => {
      const now = performance.now();
      const name = /"text":"(s\d+) /.exec(line)?.[1];
      if (name !== undefined && line.includes('"event"'))
        toClient.push(now - (sentAt.get(name) ?? Number.NaN));
    });
  }
  const [player] = clients;
  if (player === undefined) throw new Error("no player");
  request(player, { op: "acquire" });
  await sleep(300);
  const work = (async () => {
    for (let index = 0; index < 1_000; index++) {
      sentAt.set(`s${index}`, performance.now());
      game.write(`s${index} A crow caws.\r\n`);
      await sleep(25);
      sentAt.set(`c${index}`, performance.now());
      request(player, { op: "send", grant: 1, text: `c${index}` });
      await sleep(25);
    }
    await sleep(300);
  })();
  const megabytes = await peak(pid, work);
  if (toClient.length !== 2_000 || toGame.length !== 1_000)
    throw new Error(`lost some: ${toClient.length}, ${toGame.length}`);
  await it.ok("stop", "demo");
  return { toClient, toGame, megabytes };
}

async function idle(): Promise<number> {
  const it = await world(scope);
  const { pid } = await it.start();
  await it.connection();
  for (let count = 0; count < 2; count++)
    request(client(it.root), { op: "subscribe" });
  const most = await peak(pid, sleep(60_000));
  await it.ok("stop", "demo");
  return most;
}

/** As many events as an hour at 50 per second, but sent much faster. */
async function load() {
  const it = await world(scope);
  const { pid } = await it.start();
  const game = await it.connection();
  suspended(it.root);
  const total = 180_000;
  const megabytes = await peak(
    pid,
    flood(game, total).then(() => settled(it, total)),
  );
  const { latest } = await it.status();
  const reader = client(it.root);
  let events = 0;
  const from = performance.now();
  request(reader, { op: "subscribe", after: latest - 10_000 });
  const took = await new Promise<number>((resolve) => {
    createInterface({ input: reader }).on("line", (line) => {
      if (line.includes('"replay":true')) events++;
      if (events === 10_000) resolve(performance.now() - from);
    });
  });
  await it.ok("stop", "demo");
  return { megabytes, catchUp: took };
}

/** Crash a kernel that has 100 MB of history, and damage its last record. */
async function recovery() {
  const it = await world(scope);
  const { pid, session } = await it.start();
  const game = await it.connection();
  const folder = join(it.root, "data/skeria/history", session);
  const size = async () => {
    const files = await readdir(folder);
    const sizes = files.map(
      async (name) => (await stat(join(folder, name))).size,
    );
    return (await Promise.all(sizes)).reduce((sum, next) => sum + next, 0);
  };
  while ((await size()) < 100e6) {
    await flood(game, 20_000);
    await settled(it, 1);
  }
  process.kill(pid, "SIGKILL");
  await sleep(200);
  // The folder also has a lock file.
  const events = (await readdir(folder)).filter((it) => it.endsWith(".jsonl"));
  const last = events.sort().at(-1) ?? "";
  const file = await open(join(folder, last), "r+");
  await file.truncate((await file.stat()).size - 10);
  await file.close();

  const starting: number[] = [];
  const reading: number[] = [];
  for (let run = 0; run < runs; run++) {
    let from = performance.now();
    await it.start();
    starting.push(performance.now() - from);
    await it.ok("stop", "demo");
    from = performance.now();
    const text = await it.ok("replay", session, "--after", "300000", "--json");
    reading.push(performance.now() - from);
    if (!text.trimEnd().split("\n").at(-1)?.includes('"truncated"'))
      throw new Error("the damage went unnoticed");
  }
  return { bytes: await size(), starting, reading };
}

/** Report the median run and the worst one. */
function report(what: string, values: number[], unit: string, target: string) {
  const sorted = values.toSorted((a, b) => a - b);
  const digits = unit === "ms" && (sorted.at(-1) ?? 0) < 100 ? 2 : 0;
  const show = (value = Number.NaN) =>
    `${value.toFixed(unit === "MB" ? 1 : digits)} ${unit}`;
  const median = sorted[Math.floor(sorted.length / 2)];
  console.log(
    `| ${what} | ${show(median)} | ${show(sorted.at(-1))} | ${target} |`,
  );
}

function reportLatency(label: string, found: Latency[]): void {
  for (const [way, pick] of [
    ["Game to client", (it: Latency) => it.toClient],
    ["Client to game", (it: Latency) => it.toGame],
  ] as const) {
    const at = (part: number) => found.map((it) => percentile(pick(it), part));
    report(`${way}, p50${label}`, at(0.5), "ms", "2 ms");
    report(`${way}, p99${label}`, at(0.99), "ms", "10 ms");
  }
}

const times = <Result>(work: () => Promise<Result>) =>
  Promise.all(Array.from({ length: runs }, work));

console.log("| Measure | Median run | Worst run | Target |");
console.log("| --- | --- | --- | --- |");
try {
  // These wait nearly all the time, so they can share the computer.
  const [alone, behind, resting] = await Promise.all([
    times(() => latency(false)),
    times(() => latency(true)),
    times(idle),
  ]);
  reportLatency("", alone);
  reportLatency(", one client suspended", behind);
  report("Memory, idle for 60 s", resting, "MB", "32 MB");
  // These are busy, so they take turns.
  const loaded: Awaited<ReturnType<typeof load>>[] = [];
  for (let run = 0; run < runs; run++) loaded.push(await load());
  report(
    "Memory, 180,000 events, one client suspended",
    loaded.map((it) => it.megabytes),
    "MB",
    "64 MB",
  );
  report(
    "Catch-up, 10,000 events",
    loaded.map((it) => it.catchUp),
    "ms",
    "1000 ms",
  );
  const { bytes, starting, reading } = await recovery();
  const label = `after a crash with ${Math.round(bytes / 1e6)} MB`;
  report(`Start ${label}`, starting, "ms", "5000 ms");
  report(`Read the damaged end ${label}`, reading, "ms", "");
  report("Executable", [(await stat(ske)).size / 1e6], "MB", "8 MB");
} finally {
  for (const action of cleanups.reverse()) await action();
}
process.exit(0);
