import { parseRequest, type Request } from "../../src/service/messages.ts";
import { equal, runSuite, test } from "./suite.ts";

// Wire examples, before defaults are filled in or filters become sets.
// Adding an operation requires choosing a group and supplying a v1 example.
const examples = {
  // Session
  status: {},
  identify: { name: "observer" },
  sessions: {},
  "advertise-topics": { topics: { message: ["view"] } },

  // Journal
  subscribe: { after: 0, kinds: ["message"], topics: ["view"] },
  unsubscribe: {},
  history: { before: 2 },
  "get-event": { seq: 1 },
  annotate: { target: 1, topic: "view", data: { visible: true } },

  // Messaging
  message: { to: "broadcast", topic: "view", text: "Ready" },
  "input-draft": { revision: 1, text: null },
  "suggest-input": { to: 1, text: "look" },

  // Invocation
  "offer-commands": { commands: [{ name: "find", description: "Find" }] },
  call: { to: 1, command: "find" },
  reply: { call: 1, outcome: "done", text: "Found" },
  cancel: { call: 1 },
  progress: { call: 1, text: "Looking" },
  complete: { to: 1, command: "find", parameter: "name", text: "" },
  "offer-completions": { completion: 1, items: [] },
  "start-activity": { type: "search", status: { title: "Looking" } },
  "update-activity": { activity: 1, status: { title: "Found" } },
  "end-activity": { activity: 1, outcome: "done" },
  "stop-activity": { activity: 1 },

  // Authority
  acquire: {},
  renew: { grant: 1, nonce: 1 },
  release: { grant: 1 },
  send: { grant: 1, text: "look" },
  gmcp: { grant: 1, package: "Core.Ping" },
  commit: { generation: 1, revision: 1 },
  disconnect: { generation: 1 },
  resize: { columns: 100, rows: 24 },
} satisfies Record<Request["op"], object>;

const encoder = new TextEncoder();
for (const [op, fields] of Object.entries(examples)) {
  test(`v1 ${op} keeps its identity and ignores an unknown envelope field`, () => {
    const id = `req-${op}`;
    const parse = (extra: object) =>
      parseRequest(
        encoder.encode(JSON.stringify({ v: 1, op, id, ...fields, ...extra })),
      );
    const request = parse({});
    equal([request.op, request.id], [op, id]);
    equal(parse({ futureField: { version: 2 } }), request);
  });
}

await runSuite();
