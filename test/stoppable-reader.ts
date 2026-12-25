// Disposable receiver for the debugger suspension test. Use the same socket
// throughout. No signal handler or out-of-band notification of missed updates.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";

const path = process.argv[2];
if (!path) throw new Error("fixture socket required");
const socket = createConnection(path);
const send = (fields: object) =>
  socket.write(JSON.stringify({ v: 1, id: "a", ...fields }) + "\n");
let revision = 0;
let publisher = 0;
let number = 0;
let timer: NodeJS.Timeout | undefined;
for await (const line of createInterface({ input: socket })) {
  const msg = JSON.parse(line) as {
    type: string;
    client: { number: number } | number;
    data: { revision: number };
    topic: string;
    code: string;
  };
  switch (msg.type) {
    case "hello":
      send({ op: "identify", name: "dummy" });
      break;
    case "identified":
      if (typeof msg.client !== "number") throw new Error("missing identity");
      number = msg.client;
      send({
        op: "subscribe",
        topics: ["view"],
        kinds: ["message"],
        ephemeral: true,
      });
      break;
    case "recording":
      console.log(number);
      break;
    case "ephemeral":
      if (typeof msg.client === "number") throw new Error("missing origin");
      publisher = msg.client.number;
      revision = Math.max(revision, msg.data.revision);
      if (msg.topic === "view.update") {
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            send({
              op: "message",
              to: publisher,
              topic: "refresh",
              ephemeral: true,
              data: { revision },
            }),
          250,
        );
      } else {
        console.log(revision);
      }
      break;
    case "error":
      throw new Error(msg.code);
  }
}
clearTimeout(timer);
