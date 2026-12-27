/*
 * Show the other clients of a session what this one is doing, or watch what
 * they do. Nothing here is sent to the game. Run it with Node.js, one of each:
 *
 *   node examples/activity-client.ts SOCKET work [STEPS]
 *   node examples/activity-client.ts SOCKET watch
 *
 * The one that watches takes "stop ACTIVITY" as input.
 */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";
import type { ActivityStatus, SessionEvent } from "../src/session/event.ts";

const [path, role, count = "20"] = process.argv.slice(2);
const total = Number(count);
if (
  path === undefined ||
  (role !== "work" && role !== "watch") ||
  !Number.isInteger(total) ||
  total < 1
) {
  console.error("usage: activity-client.ts SOCKET work [STEPS] | watch");
  process.exit(64);
}

const socket = connect(path);
const incoming = createInterface({ input: socket, crlfDelay: Infinity });
let input: ReturnType<typeof createInterface> | undefined;
let nextId = 0;

function request(op: string, fields: object = {}): void {
  const id = `${op}-${++nextId}`;
  socket.write(`${JSON.stringify({ v: 1, id, op, ...fields })}\n`);
}

let done = 0;
let timer: NodeJS.Timeout | undefined;

const status = (): ActivityStatus => ({
  title: "Counting pebbles",
  state: "running",
  progress: { done, total, unit: "pebbles" },
  fields: [{ label: "Where", value: "the beach" }],
  text: `Next: pebble ${done + 1}`,
});

/** At most ten updates in a second are allowed. */
function work(activity: number): void {
  timer = setInterval(() => {
    if (++done < total) {
      request("update-activity", { activity, status: status() });
      return;
    }
    const summary = `counted ${total} pebbles`;
    finish(activity, { outcome: "done", summary, data: { counted: total } });
  }, 150);
}

function finish(activity: number, end: object): void {
  clearInterval(timer);
  request("end-activity", { activity, ...end });
}

const describe = ({ title, state, progress, text = "" }: ActivityStatus) =>
  `${title}, ${state}, ${progress?.done ?? 0} of ${progress?.total ?? "?"}. ${text}`;

function show(event: SessionEvent): void {
  if (event.kind === "activity")
    console.log(`#${event.seq} started: ${describe(event.status)}`);
  else if (event.kind === "activity-updated")
    console.log(`#${event.activity}: ${describe(event.status)}`);
  else if (event.kind === "activity-stop")
    console.log(`#${event.activity} was asked to stop`);
  else if (event.kind === "activity-ended") {
    const { causedBy, data } = event;
    console.log(
      `#${event.activity} ${event.outcome}: ${event.summary ?? ""} ${event.reason ?? ""}`,
      ...(causedBy === undefined ? [] : [`because of #${causedBy}`]),
      ...(data === undefined ? [] : [JSON.stringify(data)]),
    );
  }
}

socket.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
socket.on("close", () => {
  clearInterval(timer);
  input?.close();
  incoming.close();
});

try {
  for await (const line of incoming) {
    const message = JSON.parse(line) as Message;
    switch (message.type) {
      case "hello":
        request("identify", { name: role === "work" ? "counter" : "watcher" });
        break;
      case "identified":
        if (role === "work")
          request("start-activity", { type: "count", status: status() });
        else
          request("subscribe", {
            kinds: [
              "activity",
              "activity-updated",
              "activity-stop",
              "activity-ended",
            ],
            activities: true,
          });
        input = createInterface({ input: process.stdin, crlfDelay: Infinity });
        input.on("line", (line) => {
          const [, activity] = /^stop (\d+)$/.exec(line.trim()) ?? [];
          if (activity !== undefined)
            request("stop-activity", { activity: Number(activity) });
        });
        input.on("close", () => {
          process.stdin.destroy();
          socket.destroy();
        });
        break;
      case "activity-started":
        console.log(`Started #${message.activity}. End the input to leave.`);
        work(message.activity);
        break;
      case "activity-stop": {
        const by = message.client.name ?? `client ${message.client.number}`;
        const reason = `${by} asked, with ${total - done} left`;
        finish(message.activity, {
          outcome: "stopped",
          causedBy: message.seq,
          reason,
          data: { counted: done },
        });
        break;
      }
      case "activities":
        if (message.activities.length === 0) console.log("Nothing is running.");
        for (const { activity, status } of message.activities)
          console.log(`#${activity} is running: ${describe(status)}`);
        break;
      case "event":
        show(message.event);
        break;
      case "error":
        console.error(`${message.code}: ${message.message}`);
        break;
      case "bye":
        socket.destroy();
        break;
    }
  }
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  input?.close();
  socket.destroy();
}
