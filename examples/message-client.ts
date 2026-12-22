/*
 * A client that posts and replies to Skeria messages over the local socket.
 * Run it with Node.js as: node examples/message-client.ts SOCKET NAME
 */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";
import type { MessageContent } from "../src/session/event.ts";

const commands = [
  "broadcast TOPIC TEXT",
  "direct CLIENT TOPIC TEXT",
  "reply CLIENT SEQ TOPIC TEXT",
  "quit",
];

function parse(line: string): MessageContent | undefined {
  const [op, ...words] = line.trim().split(/\s+/);
  if (op !== "broadcast" && op !== "direct" && op !== "reply") return;
  const to = op === "broadcast" ? op : positive(words.shift());
  const replyTo = op === "reply" ? positive(words.shift()) : undefined;
  const [topic, ...body] = words;
  if (
    to === undefined ||
    (op === "reply" && replyTo === undefined) ||
    topic === undefined ||
    body.length === 0
  )
    return;
  return {
    to,
    topic,
    text: body.join(" "),
    ...(replyTo !== undefined && { replyTo }),
  };
}

function positive(text: string | undefined): number | undefined {
  if (text === undefined || !/^\d+$/.test(text)) return;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

const [socketPath, name] = process.argv.slice(2);
if (socketPath === undefined || name === undefined) {
  console.error("usage: message-client.ts SOCKET NAME");
  process.exit(64);
}

const socket = connect(socketPath);
const incoming = createInterface({ input: socket, crlfDelay: Infinity });
let input: ReturnType<typeof createInterface> | undefined;
let nextId = 0;

function request(id: string, op: string, fields: object = {}): void {
  socket.write(`${JSON.stringify({ v: 1, id, op, ...fields })}\n`);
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
        request("name", "identify", { name });
        break;
      case "identified":
        console.log(`Client #${message.client}`);
        request("follow", "subscribe", { last: 5, kinds: ["message"] });
        break;
      case "event": {
        const { event, replay } = message;
        if (event.kind !== "message") break;
        const { client, seq, to, topic, text, replyTo } = event;
        const sender =
          client.name === undefined
            ? `#${client.number}`
            : `${client.name} (#${client.number})`;
        const destination = to === "broadcast" ? to : `to #${to}`;
        const reply = replyTo === undefined ? "" : ` reply to #${replyTo}`;
        console.log(
          `${replay ? "Replay" : "Message"} #${seq} from ${sender} (${destination}${reply}) [${topic}]: ${text}`,
        );
        break;
      }
      case "gap":
        console.log(`History gap #${message.from}–#${message.to}`);
        break;
      case "live":
        input = createInterface({ input: process.stdin, crlfDelay: Infinity });
        input.on("line", (line) => {
          if (line.trim() === "quit") {
            input?.close();
            return;
          }
          const content = parse(line);
          if (content === undefined) console.log(commands.join("\n"));
          else request(`post-${++nextId}`, "message", content);
        });
        input.on("close", () => {
          process.stdin.destroy();
          socket.destroy();
        });
        console.log("Live. Commands:");
        console.log(commands.join("\n"));
        break;
      case "posted":
        console.log(`Posted #${message.seq}`);
        break;
      case "error":
        console.error(`${message.code}: ${message.message}`);
        if (message.id === "name" || message.id === "follow") {
          process.exitCode = 1;
          socket.destroy();
        }
        break;
      case "bye":
        console.log("The session has ended.");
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
