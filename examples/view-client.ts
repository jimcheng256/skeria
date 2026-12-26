import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { RefreshBackoff, ViewState } from "./view-state.ts";
import { requests, snapshots, viewSocket } from "./view-socket.ts";

const path = process.argv[2];
const interval = Number(process.argv[3] ?? 5000);
if (
  !path ||
  process.argv.length > 4 ||
  !Number.isSafeInteger(interval) ||
  interval < 100 ||
  interval > 60000
)
  throw new Error("usage: view-client.ts SOCKET [REFRESH_MS]");
const replyTimeout = 1000;
const prefix = snapshots + ".";
const retry = new RefreshBackoff();
async function follow(path: string) {
  const { socket, messages, send } = viewSocket(path);
  let timer: NodeJS.Timeout | undefined;
  let binding:
    { sender: number; publisher: string; state: ViewState } | undefined;
  let refreshing = false;
  let pending: string | undefined;
  function discover() {
    pending = send("status");
    timer = setTimeout(() => socket.destroy(), 5000);
  }
  function schedule(ms: number) {
    clearTimeout(timer);
    refreshing = false;
    pending = undefined;
    timer = setTimeout(discover, ms);
  }
  try {
    socket.setTimeout(5000, () => socket.destroy());
    for await (const msg of messages(snapshots)) {
      if (msg.type === "live") {
        socket.setTimeout(0);
        discover();
      }
      if (msg.type === "status" && msg.id === pending) {
        const peer = msg.status.connected.find((p) =>
          p.topics?.message?.some(
            (topic) => topic.startsWith(prefix) && topic.length > prefix.length,
          ),
        );
        const topic = peer?.topics?.message?.find(
          (t) => t.startsWith(prefix) && t.length > prefix.length,
        );
        if (!peer || !topic) {
          binding = undefined;
          console.log("Unavailable");
          schedule(retry.next());
          continue;
        }
        const publisher = topic.slice(prefix.length);
        if (
          binding?.sender !== peer.number ||
          binding.publisher !== publisher
        ) {
          binding = {
            sender: peer.number,
            publisher,
            state: new ViewState(peer.number, {
              publisher,
              view: "counter",
            }),
          };
          console.log("Selected", publisher);
        }
        clearTimeout(timer);
        refreshing = true;
        pending = send("message", {
          to: peer.number,
          topic: requests,
          ephemeral: true,
          data: {
            ...binding.state.refresh(randomUUID()),
          },
        });
        timer = setTimeout(() => {
          console.log("Refresh timed out");
          schedule(retry.next());
        }, replyTimeout);
      }
      if (msg.type === "error" && msg.id === pending) schedule(retry.next());
      if (
        msg.type !== "ephemeral" ||
        !binding ||
        msg.topic !== prefix + binding.publisher
      )
        continue;
      const directed = msg.to !== "broadcast";
      if (msg.client.number !== binding.sender) continue;
      if (directed && !refreshing) continue;
      const result = binding.state.receive(
        msg.client.number,
        directed ? "directed" : "broadcast",
        msg.data,
      );
      if (result === "ignored") continue;
      const frame = binding.state.current;
      if (!frame) continue;
      if (result === "updated") console.log("Value", frame.data);
      else console.log("Confirmed", frame.revision);
      // Broadcasts must never postpone revalidation.
      if (directed) {
        retry.reset();
        schedule(interval);
      }
    }
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
for (;;) {
  try {
    await follow(path);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      ["ECONNRESET", "ENOENT", "ECONNREFUSED", "EPIPE"].includes(
        String(error.code),
      )
    ))
      throw error;
  }
  console.log("Disconnected");
  await sleep(retry.next());
}
