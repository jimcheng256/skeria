import { grid, validSize } from "./view-grid.ts";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { requests, snapshots, viewSocket } from "./view-socket.ts";

const path = process.argv[2];
if (!path || process.argv.length !== 3)
  throw new Error("usage: view-publisher.ts SOCKET");
const { send, messages, socket } = viewSocket(path);
const publisher = randomUUID();
const topic = snapshots + "." + publisher;
let revision = 0;
const faults: { drop: boolean; hold: boolean; release?: () => void } = {
  drop: false,
  hold: false,
};
let built = 0;
function deliver(to: number, data: object) {
  const reply = () => {
    send("message", { topic, to, ephemeral: true, data });
  };
  if (faults.hold) {
    faults.hold = false;
    faults.release = reply;
    console.log("Held snapshot");
    return;
  }
  reply();
}
let input: ReturnType<typeof createInterface> | undefined;
function publish() {
  const data = {
    publisher,
    view: "counter",
    revision,
    data: revision,
  };
  send("message", { topic, to: "broadcast", ephemeral: true, data });
}
try {
  for await (const msg of messages(requests)) {
    if (msg.type === "live")
      send("advertise-topics", { topics: { message: [topic] } });
    if (msg.type === "topics-advertised") {
      console.log("Ready", publisher);
      input = createInterface({ input: process.stdin });
      input.on("close", () => socket.destroy());
      input.on("line", (command: string) => {
        switch (command.trim()) {
          case "next":
            revision++;
            publish();
            break;
          case "quiet":
            revision++;
            console.log("Silent revision", revision);
            break;
          case "drop":
            faults.drop = true;
            console.log("Dropping next request");
            break;
          case "hold":
            if (!faults.release) {
              faults.hold = true;
              console.log("Holding next grid");
            }
            break;
          case "release":
            faults.release?.();
            delete faults.release;
            faults.hold = false;
            console.log("Released");
            break;
          case "stats":
            console.log("Grids built", built);
            break;
          case "quit":
            socket.destroy();
            break;
          default:
            console.log(
              "Commands: next, quiet, drop, hold, release, stats, quit",
            );
        }
      });
    }
    if (
      msg.type !== "ephemeral" ||
      msg.topic !== requests ||
      msg.to === "broadcast"
    )
      continue;
    const body = msg.data;
    if (
      !body ||
      typeof body !== "object" ||
      !("publisher" in body) ||
      body["publisher"] !== publisher ||
      typeof body["view"] !== "string" ||
      !body["view"] ||
      body["view"].length > 64 ||
      typeof body["request"] !== "string" ||
      !body["request"] ||
      body["request"].length > 64
    )
      continue;
    if (faults.drop) {
      faults.drop = false;
      console.log("Dropped request");
      continue;
    }
    const view = body["view"],
      request = body["request"];
    const base = { publisher, view, request, revision };
    if (view === "counter") {
      send("message", {
        topic,
        to: msg.client.number,
        ephemeral: true,
        data: { ...base, data: revision },
      });
    } else if (view.startsWith("grid-") && validSize(body["size"])) {
      built++;
      deliver(msg.client.number, {
        ...base,
        data: grid(body["size"], revision),
      });
    }
  }
} finally {
  input?.close();
  process.stdin.destroy();
}
