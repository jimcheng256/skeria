import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";

export const snapshots = "demo.snapshot";
export const requests = "demo.refresh";

// Keep the IPC acknowledgement ID separate from the application request.
export function viewSocket(path: string) {
  const socket = connect(path);
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  socket.once("close", () => {
    lines.close();
  });
  let serial = 0;
  function send(op: string, fields: object = {}) {
    const id = String(++serial);
    socket.write(JSON.stringify({ v: 1, op, id, ...fields }) + "\n");
    return id;
  }
  async function* messages(topic: string) {
    try {
      for await (const line of lines) {
        const msg = JSON.parse(line) as Message;
        if (msg.type === "hello") {
          const caps = msg.capabilities;
          const limits = caps?.directedEphemeral;
          if (
            caps?.ephemeralBroadcast !== true ||
            !limits ||
            ![
              limits.maximumDataBytes,
              limits.maximumPendingBytes,
              limits.maximumTotalPendingBytes,
            ].every((n) => Number.isSafeInteger(n) && n > 0)
          )
            throw new Error(
              "This example requires directed and broadcast ephemeral delivery",
            );
          send("subscribe", {
            kinds: ["message"],
            topics: [topic],
            ephemeral: true,
          });
        } else if (msg.type === "bye") return;
        else if (
          msg.type === "error" &&
          !["unknown-client", "not-ready", "backlog"].includes(msg.code)
        )
          throw new Error(msg.message);
        else yield msg;
      }
    } finally {
      socket.destroy();
    }
  }
  return { send, messages, socket };
}
