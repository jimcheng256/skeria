/** Advertise an annotation topic, or discover and follow a publisher's topics. */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";

const [path, mode, numberText] = process.argv.slice(2);
const number = Number(numberText);
if (
  path === undefined ||
  (mode !== "publish" && mode !== "watch") ||
  !Number.isSafeInteger(number) ||
  number < 1
) {
  console.error(
    "usage: topic-client.ts SOCKET publish TARGET | SOCKET watch CLIENT",
  );
  process.exit(64);
}

const socket = connect(path);
const incoming = createInterface({ input: socket, crlfDelay: Infinity });
let input: ReturnType<typeof createInterface> | undefined;
let requestNumber = 0;

function request(op: string, fields: object = {}): void {
  socket.write(
    `${JSON.stringify({ v: 1, id: String(++requestNumber), op, ...fields })}\n`,
  );
}

function command(line: string): void {
  switch (line.trim()) {
    case "post":
      request("annotate", {
        target: number,
        topic: "map.room",
        data: "welcome",
      });
      request("annotate", {
        target: number,
        topic: "mapper.note",
        data: "unrelated",
      });
      request("message", {
        to: "broadcast",
        topic: "chat.example",
        text: "Unrelated message.",
      });
      request("message", {
        to: "broadcast",
        topic: "map.exit",
        text: "Undeclared message.",
      });
      break;
    case "withdraw":
      request("advertise-topics", { topics: {} });
      break;
    case "quit":
      input?.close();
      break;
    default:
      console.log("Commands: post, withdraw, quit");
  }
}

socket.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
socket.on("close", () => {
  input?.close();
  incoming.close();
});

try {
  for await (const line of incoming) {
    const message = JSON.parse(line) as Message;
    switch (message.type) {
      case "hello":
        if (mode === "publish")
          request("advertise-topics", { topics: { annotation: ["map"] } });
        else request("status");
        break;
      case "topics-advertised":
        if (input !== undefined) {
          console.log("Hints withdrawn.");
          break;
        }
        input = createInterface({ input: process.stdin, crlfDelay: Infinity });
        input.on("line", command);
        input.on("close", () => {
          process.stdin.destroy();
          socket.destroy();
        });
        console.log(
          `Publisher #${message.client ?? "?"}. Commands: post, withdraw, quit`,
        );
        break;
      case "status": {
        const publisher = message.status.connected.find(
          (client) => client.number === number,
        );
        const hints = publisher?.topics;
        if (hints === undefined)
          throw new Error(`No topic hints for client #${number}`);
        const topics = [
          ...new Set([...(hints.message ?? []), ...(hints.annotation ?? [])]),
        ];
        console.log(`Discovered #${number}: ${JSON.stringify(hints)}`);
        request("subscribe", { kinds: ["annotation", "message"], topics });
        break;
      }
      case "live":
        console.log("Live.");
        break;
      case "event": {
        const { event } = message;
        if (event.client?.number !== number) break;
        if (event.kind === "message")
          console.log(`Message [${event.topic}]: ${event.text}`);
        if (event.kind === "annotation")
          console.log(
            `Annotation [${event.topic}] on #${event.target}: ${JSON.stringify(event.data)}`,
          );
        break;
      }
      case "posted":
      case "annotated":
        console.log(`Recorded #${message.seq}`);
        break;
      case "error":
        throw new Error(`${message.code}: ${message.message}`);
      case "bye":
        socket.destroy();
        break;
    }
  }
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
} finally {
  input?.close();
  socket.destroy();
}
