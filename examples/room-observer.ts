/*
 * An example client: works out which room the player is in, and draws a map. It
 * only reads, so it can be paused, stopped and restarted at any time. Run it
 * with Node.js, next to "ske play":
 *
 *   node examples/room-observer.ts SOCKET CHECKPOINT
 *
 * SOCKET is the session's socket, by default in ~/.local/state/skeria/run/.
 * CHECKPOINT is a file of its own, in which it remembers how far it has read.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";

/** All that it knows. Reading the same events again gives the same state. */
interface State {
  session: string;
  /** The last event that this state includes. */
  seq: number;
  /** The last line, because a room's name comes before its exits. */
  lastLine: string;
  /** The last direction sent, until a room appears. */
  heading: string | null;
  room: string | null;
  moves: number;
  /** For each room, where its exits lead, as far as is known. */
  map: Record<string, Record<string, string | null>>;
  /** False if part of the history was missing. */
  isComplete: boolean;
}

interface GameEvent {
  seq: number;
  kind: string;
  text?: string;
}

interface Message {
  type: string;
  session?: string;
  event?: GameEvent;
  to?: number;
  message?: string;
}

const fresh = (session: string): State => ({
  session,
  seq: 0,
  lastLine: "",
  heading: null,
  room: null,
  moves: 0,
  map: {},
  isComplete: true,
});

/** Take in one event. Returns whether the room or the map may have changed. */
function apply(state: State, { seq, kind, text = "" }: GameEvent): boolean {
  state.seq = seq;
  if (kind === "input") {
    if (/^(north|south|east|west)$/.test(text)) state.heading = text;
    return false;
  }
  if (kind !== "line") return false;
  const name = state.lastLine;
  state.lastLine = text;
  const exits = /^\[Exits: (.*)\]$/.exec(text)?.[1];
  if (exits === undefined) return false;
  const known = state.map[name] ?? {};
  state.map[name] = Object.fromEntries(
    exits.split(", ").map((exit) => [exit, known[exit] ?? null]),
  );
  if (state.room !== null && state.room !== name) {
    state.moves++;
    const from = state.map[state.room];
    if (state.heading !== null && from !== undefined)
      from[state.heading] = name;
  }
  state.room = name;
  state.heading = null;
  return true;
}

function describe(state: State): string {
  const map = Object.entries(state.map).map(
    ([room, exits]) =>
      `  ${room}: ${Object.entries(exits)
        .map(([exit, to]) => `${exit} → ${to ?? "?"}`)
        .join(", ")}`,
  );
  const doubt = state.isComplete ? "" : " (history is missing)";
  return [
    `Room: ${state.room ?? "unknown"}, after ${state.moves} moves${doubt}`,
    ...map,
  ].join("\n");
}

function load(path: string): State | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as State;
  } catch {
    return undefined;
  }
}

/** Replace the file in one step, so that a crash cannot leave half of it. */
function save(path: string, state: State): void {
  writeFileSync(`${path}.new`, JSON.stringify(state));
  renameSync(`${path}.new`, path);
}

const [socketPath, checkpoint] = process.argv.slice(2);
if (socketPath === undefined || checkpoint === undefined) {
  console.error("usage: room-observer.ts SOCKET CHECKPOINT");
  process.exit(64);
}

const socket = connect(socketPath);
socket.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
let state = fresh("");
let isLive = false;

for await (const line of createInterface({ input: socket })) {
  const message = JSON.parse(line) as Message;
  switch (message.type) {
    case "hello": {
      const saved = load(checkpoint);
      const session = message.session ?? "";
      state = saved?.session === session ? saved : fresh(session);
      console.log(`-- reading on from event ${state.seq}`);
      const request = { v: 1, id: "a", op: "subscribe", after: state.seq };
      socket.write(`${JSON.stringify(request)}\n`);
      break;
    }
    case "event": {
      if (message.event === undefined) break;
      const isNews = apply(state, message.event);
      // While catching up, only the result matters.
      if (isLive) save(checkpoint, state);
      if (isLive && isNews) console.log(describe(state));
      break;
    }
    case "gap":
      state.seq = message.to ?? state.seq;
      state.isComplete = false;
      break;
    case "live":
      isLive = true;
      save(checkpoint, state);
      console.log(describe(state));
      break;
    case "error":
      console.error(message.message);
      process.exit(1);
      break;
    case "bye":
      console.log("-- the session has ended");
      break;
  }
}
