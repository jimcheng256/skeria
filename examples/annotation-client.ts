/** Watch annotations, or append one to an existing journal entry. */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";

const [path, targetText, topic, json, ...extra] = process.argv.slice(2);
const target = Number(targetText);
if (
  path === undefined ||
  extra.length !== 0 ||
  (targetText !== undefined &&
    (!Number.isSafeInteger(target) ||
      target < 1 ||
      topic === undefined ||
      json === undefined))
) {
  console.error("usage: annotation-client.ts SOCKET [TARGET TOPIC JSON]");
  process.exit(64);
}

try {
  const data = json === undefined ? undefined : (JSON.parse(json) as unknown);
  const socket = connect(path);
  const incoming = createInterface({ input: socket, crlfDelay: Infinity });
  socket.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  socket.on("close", () => {
    incoming.close();
  });
  const request = (op: string, fields: object) =>
    socket.write(`${JSON.stringify({ v: 1, id: op, op, ...fields })}\n`);

  try {
    for await (const line of incoming) {
      const message = JSON.parse(line) as Message;
      switch (message.type) {
        case "hello":
          if (data === undefined)
            request("subscribe", { after: 0, kinds: ["annotation"] });
          else request("identify", { name: "annotation demo" });
          break;
        case "identified":
          request("annotate", { target, topic, data });
          break;
        case "live":
          console.log("Live.");
          break;
        case "event": {
          const { event, replay } = message;
          if (event.kind === "annotation")
            console.log(
              `${replay ? "Replay" : "Annotation"} #${event.seq} on #${event.target} from client #${event.client.number} [${event.topic}]: ${JSON.stringify(event.data)}`,
            );
          break;
        }
        case "gap":
          console.log(`History gap #${message.from}–#${message.to}`);
          break;
        case "annotated":
          console.log(`Annotated #${target} at #${message.seq}`);
          break;
        case "error":
          console.error(`${message.code}: ${message.message}`);
          process.exitCode = 1;
          break;
      }
      if (["annotated", "error", "bye"].includes(message.type)) break;
    }
  } finally {
    socket.destroy();
  }
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
