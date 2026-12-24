/*
 * Offer a command that sends to the game by itself: "/walk north, east". It
 * borrows control from the client that calls it, shows what it is doing, and
 * gives control back. Run it with Node.js, and type "/walk" in "ske play":
 *
 *   node examples/drive-client.ts SOCKET [MILLISECONDS]
 *
 * It waits that long between two commands. End the input to leave.
 */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";
import type { ActivityStatus } from "../src/session/event.ts";

const [path, pause = "1000"] = process.argv.slice(2);
const interval = Number(pause);
if (path === undefined || !Number.isInteger(interval) || interval < 0) {
  console.error("usage: drive-client.ts SOCKET [MILLISECONDS]");
  process.exit(64);
}

interface Walk {
  readonly call: number;
  readonly commands: readonly string[];
  sent: number;
  grant?: number;
  activity?: number;
}

const socket = connect(path);
const incoming = createInterface({ input: socket, crlfDelay: Infinity });
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let walk: Walk | undefined;
let caller = 0;
let timer: NodeJS.Timeout | undefined;
let nextId = 0;

function request(op: string, fields: object = {}): void {
  const id = `${op}-${++nextId}`;
  if (socket.writable)
    socket.write(`${JSON.stringify({ v: 1, id, op, ...fields })}\n`);
}

const status = ({ commands, sent }: Walk): ActivityStatus => ({
  title: "Walk",
  state: "running",
  progress: { done: sent, total: commands.length, unit: "commands" },
  text: `Next: ${commands[sent] ?? "nothing"}`,
});

/** Only once control is there and the activity has a number. */
function step(): void {
  if (walk?.grant === undefined || walk.activity === undefined) return;
  const { grant, activity, commands } = walk;
  const text = commands[walk.sent];
  if (text === undefined) {
    finish({ outcome: "done", summary: "all sent" });
    return;
  }
  request("send", { grant, text, causedBy: activity });
  walk.sent++;
  request("update-activity", { activity, status: status(walk) });
  timer = setTimeout(step, interval);
}

/** Control goes back before the activity ends. */
function finish(end: object): void {
  clearTimeout(timer);
  if (walk?.grant !== undefined) request("release", { grant: walk.grant });
  if (walk?.activity !== undefined)
    request("end-activity", { activity: walk.activity, ...end });
  walk = undefined;
}

function called(message: Extract<Message, { type: "call" }>): void {
  const { call, client } = message;
  const reply = (outcome: string, text: string) => {
    request("reply", { call, outcome, text });
  };
  const { commands: line } = message.arguments;
  const commands = (typeof line === "string" ? line : "")
    .split(",")
    .map((command) => command.trim())
    .filter((command) => command !== "");
  if (walk !== undefined) reply("failed", "It is still walking.");
  else if (commands.length === 0) reply("failed", "Name some commands.");
  else {
    walk = { call, commands, sent: 0 };
    caller = client.number;
    request("status");
  }
}

socket.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
socket.on("close", () => {
  clearTimeout(timer);
  input.close();
  incoming.close();
});
input.on("close", () => {
  process.stdin.destroy();
  socket.destroy();
});

try {
  for await (const line of incoming) {
    const message = JSON.parse(line) as Message;
    switch (message.type) {
      case "hello":
        request("identify", { name: "walker" });
        request("offer-commands", {
          commands: [
            {
              name: "walk",
              description: "Send commands, one after another",
              parameters: [
                {
                  name: "commands",
                  type: "string",
                  required: true,
                  rest: true,
                },
              ],
            },
          ],
        });
        break;
      case "commands-offered":
        console.log("Offered. End the input to leave.");
        break;
      case "call":
        called(message);
        break;
      case "status": {
        if (walk === undefined) break;
        // Only from the one that asked, and never from a third client.
        const holder = message.status.connected.find((one) => one.controlling);
        const takeover = holder?.number === caller;
        request("acquire", { takeover });
        break;
      }
      case "acquired":
        if (walk === undefined) break;
        walk.grant = message.grant;
        request("start-activity", {
          type: "walk",
          status: status(walk),
          causedBy: walk.call,
        });
        break;
      case "activity-started":
        if (walk === undefined) break;
        walk.activity = message.activity;
        request("reply", {
          call: walk.call,
          outcome: "done",
          text: `${walk.commands.length} commands`,
        });
        step();
        break;
      case "activity-stop":
        finish({ outcome: "stopped", summary: "stopped on request" });
        break;
      case "revoked":
        // Someone else decides now. It never takes control back by itself.
        if (walk?.grant !== message.grant) break;
        delete walk.grant;
        finish({ outcome: "stopped", summary: "control was taken" });
        break;
      case "error":
        console.error(`${message.code}: ${message.message}`);
        if (message.code === "control-held" && walk !== undefined) {
          request("reply", {
            call: walk.call,
            outcome: "failed",
            text: "Another client has control.",
          });
          walk = undefined;
        }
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
  clearTimeout(timer);
  input.close();
  socket.destroy();
}
