/*
 * Offer commands to the other clients of a session, or call them. Nothing here
 * is sent to the game. Run it with Node.js, one of each:
 *
 *   node examples/command-client.ts SOCKET offer
 *   node examples/command-client.ts SOCKET call
 */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { OfferedCommand } from "../src/service/commands.ts";
import type { Message } from "../src/service/messages.ts";

const [path, role] = process.argv.slice(2);
if (path === undefined || (role !== "offer" && role !== "call")) {
  console.error("usage: command-client.ts SOCKET offer|call");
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

const commands: readonly OfferedCommand[] = [
  {
    name: "roll",
    description: "Roll a die",
    parameters: [{ name: "sides", type: "number", required: true }],
  },
  {
    name: "greet",
    description: "Greet someone",
    parameters: [
      {
        name: "who",
        type: "string",
        required: true,
        rest: true,
        completes: true,
      },
    ],
  },
  {
    name: "count",
    description: "Count slowly",
    parameters: [{ name: "to", type: "number", required: true }],
    mode: "task",
  },
];

const people = ["Ann of the Hill", "Anton", "Berta"];

/** Calls that are still counting. */
const counting = new Map<number, NodeJS.Timeout>();

function answer({ call, command, arguments: given }: Called): void {
  const reply = (outcome: "done" | "failed", text: string) => {
    request("reply", { call, outcome, text });
  };
  if (command === "greet") {
    reply("done", `Hello, ${given["who"] as string}!`);
    return;
  }
  const limit = given[command === "roll" ? "sides" : "to"];
  // The kernel does not compare the arguments with what was offered.
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1)
    reply("failed", "That needs a whole number from 1.");
  else if (command === "roll")
    reply("done", `You roll ${1 + Math.floor(Math.random() * limit)}.`);
  else {
    let count = 0;
    const timer: NodeJS.Timeout = setInterval(() => {
      request("progress", { call, text: `${++count} of ${limit}` });
      if (count < limit) return;
      clearInterval(timer);
      counting.delete(call);
      reply("done", `Counted to ${limit}.`);
    }, 50);
    counting.set(call, timer);
  }
}

type Called = Extract<Message, { type: "call" }>;
type Offers = Extract<Message, { type: "commands" }>["clients"];

function list(clients: Offers): void {
  if (clients.length === 0) console.log("Nothing is offered.");
  for (const { client, commands } of clients)
    for (const { name, description, parameters = [] } of commands) {
      const hints = parameters.map((one) => ` ${one.name.toUpperCase()}`);
      console.log(
        `#${client.number} ${client.name ?? ""}: /${name}${hints.join("")}  ${description}`,
      );
    }
}

/** Such as "4 roll 6" or "cancel 12". */
function typed(line: string, clients: Offers): void {
  const [to, name, ...words] = line.trim().split(/\s+/);
  if (to === "cancel") {
    request("cancel", { call: Number(name) });
    return;
  }
  const command = clients
    .find(({ client }) => client.number === Number(to))
    ?.commands.find((one) => one.name === name);
  if (command === undefined) {
    console.log("CLIENT COMMAND [ARGUMENT]... | cancel CALL");
    return;
  }
  const values = (command.parameters ?? []).flatMap(
    ({ name, type, rest }, index) => {
      const word = rest ? words.slice(index).join(" ") : words[index];
      if (word === undefined || word === "") return [];
      const isNumber = type === "number" && Number.isFinite(Number(word));
      return [[name, isNumber ? Number(word) : word]];
    },
  );
  request("call", {
    to: Number(to),
    command: command.name,
    arguments: Object.fromEntries(values) as Record<string, string | number>,
  });
}

socket.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
socket.on("close", () => {
  for (const timer of counting.values()) clearInterval(timer);
  input?.close();
  incoming.close();
});

let clients: Offers = [];
try {
  for await (const line of incoming) {
    const message = JSON.parse(line) as Message;
    switch (message.type) {
      case "hello":
        request("identify", { name: role === "offer" ? "dice" : "caller" });
        break;
      case "identified":
        if (role === "offer") request("offer-commands", { commands });
        // No events are wanted, but a list of kinds cannot be empty.
        else request("subscribe", { kinds: ["message"], commands: true });
        input = createInterface({ input: process.stdin, crlfDelay: Infinity });
        input.on("line", (line) => {
          if (role === "call") typed(line, clients);
        });
        input.on("close", () => {
          process.stdin.destroy();
          socket.destroy();
        });
        break;
      case "commands-offered":
        console.log(`Offered as #${message.client}. End the input to leave.`);
        break;
      case "call":
        console.log(`Call #${message.call} of ${message.command}`);
        answer(message);
        break;
      case "complete": {
        const { completion, text } = message;
        const items = people
          .filter((name) => name.toLowerCase().includes(text.toLowerCase()))
          .map((value) => ({ value }));
        request("offer-completions", { completion, items });
        break;
      }
      case "call-stopped":
        clearInterval(counting.get(message.call));
        counting.delete(message.call);
        console.log(`Call #${message.call} was ${message.reason}`);
        break;
      case "commands":
        clients = message.clients;
        list(clients);
        break;
      case "call-progress":
        console.log(`Call #${message.call}: ${message.text}`);
        break;
      case "call-ended":
        console.log(
          `Call #${message.call} ${message.outcome}: ${message.text ?? ""}`,
        );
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
  input?.close();
  socket.destroy();
}
