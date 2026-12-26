import { ViewDisplay } from "./view-display.ts";
import { createInterface } from "node:readline";
import { validSize, validRows, type Size } from "./view-grid.ts";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { RefreshBackoff, ViewState } from "./view-state.ts";
import { requests, snapshots, viewSocket } from "./view-socket.ts";

const path = process.argv[2];
const interval = Number(process.argv[3] ?? 5000);
let size: Size | undefined =
  process.argv.length === 6
    ? { width: Number(process.argv[4]), height: Number(process.argv[5]) }
    : undefined;
if (
  !path ||
  (process.argv.length > 4 && !validSize(size)) ||
  !Number.isSafeInteger(interval) ||
  interval < 100 ||
  interval > 60000
)
  throw new Error("usage: view-client.ts SOCKET [REFRESH_MS [WIDTH HEIGHT]]");
let resized: (() => void) | undefined;
if (size) {
  const input = createInterface({ input: process.stdin });
  input.on("line", (line: string) => {
    if (line.trim() === "quit") process.exit(0);
    const [command, w, h, extra] = line.trim().split(/\s+/);
    const next = { width: Number(w), height: Number(h) };
    if (command !== "resize" || extra !== undefined || !validSize(next)) {
      console.log("Use resize WIDTH HEIGHT (1-128) or quit");
      return;
    }
    size = next;
    resized?.();
  });
}
const replyTimeout = 1000;
const display = new ViewDisplay(
  (frame) => {
    if (size) {
      if (!validRows(frame.data, size)) return;
      console.log(
        "Grid",
        `${size.width}x${size.height}`,
        "revision",
        frame.revision,
      );
      console.log(frame.data.join("\n"));
    } else console.log("Value", frame.data);
  },
  (status) => {
    console.log(status);
  },
);
const prefix = snapshots + ".";
const retry = new RefreshBackoff();
async function follow(path: string) {
  const { socket, messages, send } = viewSocket(path);
  let timer: NodeJS.Timeout | undefined;
  let binding:
    { sender: number; publisher: string; state: ViewState } | undefined;
  let wanted = -1;
  let requestedRevision = -1;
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
        resized = () => {
          display.reset("Initializing");
          binding = undefined;
          wanted = -1;
          schedule(0);
        };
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
          display.reset("Unavailable");
          schedule(retry.next());
          continue;
        }
        const publisher = topic.slice(prefix.length);
        if (
          binding?.sender !== peer.number ||
          binding.publisher !== publisher
        ) {
          wanted = -1;
          display.reset("Initializing");
          binding = {
            sender: peer.number,
            publisher,
            state: new ViewState(peer.number, {
              publisher,
              view: size ? "grid-" + randomUUID() : "counter",
            }),
          };
          console.log("Selected", publisher);
        }
        clearTimeout(timer);
        requestedRevision = wanted;
        refreshing = true;
        pending = send("message", {
          to: peer.number,
          topic: requests,
          ephemeral: true,
          data: {
            ...binding.state.refresh(randomUUID()),
            ...(size && { size }),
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
      if (size && !directed) {
        // The shared counter revision invalidates every tailored grid.
        const notice = msg.data;
        if (
          !notice ||
          typeof notice !== "object" ||
          !("publisher" in notice) ||
          notice["publisher"] !== binding.publisher ||
          notice["view"] !== "counter"
        )
          continue;
        const rev = notice["revision"];
        if (
          typeof rev !== "number" ||
          !Number.isSafeInteger(rev) ||
          rev <= Math.max(wanted, binding.state.current?.revision ?? -1)
        )
          continue;
        wanted = rev;
        if (!pending) schedule(0);
        continue;
      }
      if (directed && !refreshing) continue;
      if (size) {
        const frame = msg.data;
        if (
          !frame ||
          typeof frame !== "object" ||
          !("data" in frame) ||
          !validRows(frame.data, size)
        )
          continue;
      }
      const result = binding.state.receive(
        msg.client.number,
        directed ? "directed" : "broadcast",
        msg.data,
      );
      if (result === "ignored") continue;
      const frame = binding.state.current;
      if (!frame) continue;
      if (result === "updated") display.update(frame);
      else console.log("Confirmed", frame.revision);
      // Broadcasts must never postpone revalidation.
      if (directed) {
        const current = frame.revision;
        // One immediate follow-up for a change during the fetch. Back off
        // if the publisher still returns a view behind its own announcement.
        if (current < requestedRevision) schedule(retry.next());
        else {
          if (current >= wanted) display.confirm(interval + replyTimeout);
          retry.reset();
          schedule(wanted > current ? 0 : interval);
        }
      }
    }
  } finally {
    display.reset("Unavailable");
    resized = undefined;
    clearTimeout(timer);
    socket.destroy();
  }
}
display.reset("Initializing");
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
