/** Observe Skeria editor drafts and explicitly suggest replacement text. */
import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { Message } from "../src/service/messages.ts";

const [path, name] = process.argv.slice(2);
if (path === undefined || name === undefined) {
  console.error("usage: input-draft-client.ts SOCKET NAME");
  process.exit(64);
}

const socket = connect(path);
const incoming = createInterface({ input: socket, crlfDelay: Infinity });
const revisions = new Map<number, number>();
const awaiting = new Map<string, number>();
const forwarded = new Map<string, number>();
let input: ReturnType<typeof createInterface> | undefined;
let nextId = 0;

function request(id: string, op: string, fields: object): void {
  socket.write(`${JSON.stringify({ v: 1, id, op, ...fields })}\n`);
}

function command(line: string): void {
  if (line.trim() === "quit") {
    input?.close();
    return;
  }
  const [, mode, client, body] =
    /^(suggest(?:-at)?)\s+(\d+)\s+(.+)$/.exec(line) ?? [];
  const to = Number(client);
  if (body === undefined || !Number.isSafeInteger(to) || to < 1) {
    console.log("suggest CLIENT TEXT | suggest-at CLIENT REVISION TEXT | quit");
    return;
  }
  let text = body;
  let baseRevision = revisions.get(to);
  if (mode === "suggest-at") {
    const explicit = /^(\d+)\s+(.+)$/.exec(body);
    baseRevision = Number(explicit?.[1]);
    if (
      explicit?.[2] === undefined ||
      !Number.isSafeInteger(baseRevision) ||
      baseRevision < 1
    ) {
      console.log(
        "Use suggest-at CLIENT REVISION TEXT with a positive revision.",
      );
      return;
    }
    text = explicit[2];
  }
  if (baseRevision === undefined) {
    console.log(`No visible revision for client #${to}.`);
    return;
  }
  if (awaiting.size >= 32) {
    console.log("Wait for pending suggestions to be acknowledged.");
    return;
  }
  const id = `suggest-${++nextId}`;
  awaiting.set(id, to);
  request(id, "suggest-input", { to, baseRevision, text });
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
        request("watch", "subscribe", { inputDrafts: "watch" });
        break;
      case "live":
        input = createInterface({ input: process.stdin, crlfDelay: Infinity });
        input.on("line", command);
        input.on("close", () => {
          process.stdin.destroy();
          socket.destroy();
        });
        console.log(
          "Live. Try suggest CLIENT TEXT or suggest-at CLIENT REVISION TEXT.",
        );
        break;
      case "input-draft": {
        const { client, revision, text, appliedSuggestion } = message;
        if (text === null) revisions.delete(client.number);
        else revisions.set(client.number, revision);
        console.log(
          `Draft #${client.number} revision ${revision}: ${text === null ? "(withdrawn)" : JSON.stringify(text)}`,
        );
        if (
          appliedSuggestion !== undefined &&
          forwarded.get(appliedSuggestion) === client.number
        ) {
          forwarded.delete(appliedSuggestion);
          console.log(
            `Applied ${appliedSuggestion} by #${client.number} at revision ${revision}: ${JSON.stringify(text)}`,
          );
        }
        break;
      }
      case "suggestion-forwarded": {
        const target = awaiting.get(message.id);
        awaiting.delete(message.id);
        if (target !== undefined) {
          const oldest = forwarded.keys().next().value;
          if (forwarded.size >= 32 && oldest !== undefined)
            forwarded.delete(oldest);
          forwarded.set(message.suggestion, target);
        }
        console.log(`Forwarded ${message.suggestion}`);
        break;
      }
      case "error":
        if (message.id !== undefined) awaiting.delete(message.id);
        console.error(`${message.code}: ${message.message}`);
        if (message.id === "name" || message.id === "watch") {
          process.exitCode = 1;
          socket.destroy();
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
  input?.close();
  socket.destroy();
}
