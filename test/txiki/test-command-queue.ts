import { CommandQueue } from "../../src/cli/command-queue.ts";
import { canFillScreen } from "../../src/cli/full-screen.ts";
import { hidesInput } from "../../src/cli/hidden-input.ts";
import type { EventBody, SessionEvent } from "../../src/session/event.ts";
import { equal, runSuite, test } from "./suite.ts";

const quiet = () => new Promise((resolve) => setTimeout(resolve, 5));

function setUp() {
  const sent: { id: string; grant: number; text: string }[] = [];
  const asked: string[] = [];
  const refused: string[] = [];
  const failures: unknown[] = [];
  let idle = 0;
  let isBroken = false;
  const queue = new CommandQueue({
    request: async (op, fields) => {
      // Like a socket, which takes a moment.
      await Promise.resolve();
      if (isBroken) throw new Error("gone");
      if (op === "send") sent.push(fields as (typeof sent)[number]);
      else asked.push(`${op} ${JSON.stringify(fields)}`);
    },
    refused: ({ text }, reason) => void refused.push(`${text}: ${reason}`),
    idle: () => idle++,
    failed: (error) => failures.push(error),
  });
  return {
    queue,
    sent,
    asked,
    refused,
    failures,
    idle: () => idle,
    texts: () => sent.map(({ text }) => text),
    break: () => {
      isBroken = true;
    },
  };
}

test("commands wait for control, and leave in order", async () => {
  const { queue, texts, asked, sent } = setUp();
  await queue.acquire(true);
  for (const text of ["a", "", "c"]) queue.add({ text });
  await quiet();
  equal([asked, texts()], [['acquire {"takeover":true}'], []]);
  queue.acquired(7);
  queue.add({ text: "d" });
  await quiet();
  equal(texts(), ["a", "", "c", "d"]);
  equal(
    sent.every(({ id, grant }) => grant === 7 && queue.isOwn(id)),
    true,
  );
  equal(new Set(sent.map(({ id }) => id)).size, 4);
  equal([queue.isOwn("other"), queue.isOwn(undefined)], [false, false]);
});

test("only so many are on their way at once", async () => {
  const { queue, sent, idle } = setUp();
  queue.acquired(1);
  for (let index = 0; index < 1_000; index++) queue.add({ text: `${index}` });
  await quiet();
  const limit = sent.length;
  equal(limit > 0 && limit < 1_000, true);
  queue.settled(sent[0]?.id ?? "");
  await quiet();
  equal(sent.length, limit + 1);
  equal([queue.isIdle, idle()], [false, 0]);
  for (let at = 1; at < 1_000; at++) {
    if (at >= sent.length) await quiet();
    queue.settled(sent[at]?.id ?? "");
  }
  await quiet();
  equal(
    sent.map(({ text }) => Number(text)),
    Array.from({ length: 1_000 }, (_, index) => index),
  );
  equal([queue.isIdle, idle() > 0], [true, true]);
});

test("without control, commands are refused and not kept", async () => {
  const { queue, sent, refused } = setUp();
  await queue.acquire(false);
  queue.add({ text: "a" });
  queue.acquired();
  await quiet();
  queue.acquired(1);
  await quiet();
  equal([sent, refused], [[], ["a: you do not have control"]]);
});

test("only the loss of the present grant counts", async () => {
  const { queue, texts, refused } = setUp();
  queue.acquired(2);
  equal([queue.revoked(1), queue.hasControl], [false, true]);
  equal([queue.revoked(2), queue.hasControl], [true, false]);
  queue.add({ text: "a" });
  await quiet();
  equal([texts(), refused], [[], ["a: you do not have control"]]);
});

test("the kernel can reject a command, and the next one still goes", async () => {
  const { queue, sent, refused, texts } = setUp();
  queue.acquired(1);
  queue.add({ text: "a" });
  await quiet();
  const error = { type: "error", code: "backlog", message: "full" } as const;
  equal(await queue.rejected(error), false);
  equal(await queue.rejected({ ...error, id: "other" }), false);
  const id = sent[0]?.id ?? "";
  equal(await queue.rejected({ ...error, id }), true);
  equal(await queue.rejected({ ...error, id }), false, "only once");
  queue.add({ text: "b" });
  await quiet();
  equal([refused, texts()], [["a: full"], ["a", "b"]]);
});

test("giving up control asks only if there is any", async () => {
  const { queue, asked } = setUp();
  await queue.release();
  queue.acquired(3);
  await queue.release();
  equal([asked, queue.hasControl], [['release {"grant":3}'], false]);
});

test("when the session ends, what waits is refused and nothing is left", async () => {
  const { queue, sent, refused } = setUp();
  queue.acquired(1);
  queue.add({ text: "sent" });
  await quiet();
  await queue.acquire(false);
  queue.add({ text: "late" });
  queue.ended();
  await quiet();
  equal([sent.length, refused], [1, ["late: you do not have control"]]);
  equal(queue.isIdle, true);
});

/** Events of the session that a rejoin replays. */
const header = (seq: number) =>
  ({ v: 1, session: "s", seq, time: "t", generation: 1 }) as const;
const input = (seq: number, request: string): SessionEvent => ({
  ...header(seq),
  kind: "input",
  text: "x",
  request,
});
const failed = (
  seq: number,
  input: number,
  outcome: "discarded" | "uncertain",
): SessionEvent => ({ ...header(seq), kind: "input-failed", input, outcome });

/** Five commands on their way, and one still waiting, when the socket is lost. */
async function lostWithCommands() {
  const it = setUp();
  it.queue.acquired(1);
  for (const text of ["written", "discarded", "uncertain", "never", "secret"])
    it.queue.add({ text, ...(text === "secret" && { isHidden: true }) });
  await quiet();
  const ids = Object.fromEntries(it.sent.map(({ id, text }) => [text, id]));
  it.queue.lost();
  it.queue.add({ text: "typed while lost" });
  await quiet();
  return { ...it, ids };
}

test("after a rejoin, each command is settled by what the kernel recorded", async () => {
  const { queue, ids, sent, refused, idle } = await lostWithCommands();
  equal(sent.length, 5, "nothing is sent while lost");
  equal(queue.hasControl, false);
  queue.observe(input(10, ids["written"] ?? ""));
  queue.observe(input(11, ids["discarded"] ?? ""));
  queue.observe(input(12, ids["uncertain"] ?? ""));
  queue.observe(input(13, "another client"));
  queue.observe(failed(14, 11, "discarded"));
  queue.observe(failed(15, 12, "uncertain"));
  queue.observe(failed(16, 13, "discarded"));
  const before = idle();
  equal(await queue.rejoined(true), { sent: 1, uncertain: 1, returned: 4 });
  equal(refused, [
    "discarded: the session was lost",
    "never: the session was lost",
    "secret: the session was lost",
    "typed while lost: the session was lost",
  ]);
  equal([queue.isIdle, idle() > before], [true, true]);
  // It works as before once control is back.
  queue.acquired(2);
  queue.add({ text: "after" });
  await quiet();
  equal(sent.at(-1)?.text, "after");
});

test("without all the events, a command with no record may have been sent", async () => {
  const { queue, ids, refused } = await lostWithCommands();
  queue.observe(input(10, ids["written"] ?? ""));
  equal(await queue.rejoined(false), { sent: 1, uncertain: 4, returned: 1 });
  equal(refused, ["typed while lost: the session was lost"]);
});

test("events are not taken as records unless the socket was lost", async () => {
  const { queue, sent } = setUp();
  queue.acquired(1);
  queue.add({ text: "a" });
  await quiet();
  queue.observe(input(10, sent[0]?.id ?? ""));
  queue.lost();
  equal(await queue.rejoined(true), { sent: 0, uncertain: 0, returned: 1 });
});

test("a reconnect after a lost socket refuses what waits, as at any end", async () => {
  const { queue, refused } = await lostWithCommands();
  queue.ended();
  await quiet();
  equal(refused, ["typed while lost: you do not have control"]);
  equal(queue.isIdle, true);
});

test("a kernel that cannot be reached is reported", async () => {
  const { queue, failures, break: cut } = setUp();
  queue.acquired(1);
  cut();
  queue.add({ text: "a" });
  await quiet();
  equal(failures.map(String), ["Error: gone"]);
});

test("the game hides input only with its own ECHO", () => {
  const option = (side: "local" | "remote", number: number, enabled: boolean) =>
    hidesInput({ kind: "option", side, option: number, enabled } as EventBody &
      Parameters<typeof hidesInput>[0]);
  equal(option("remote", 1, true), true);
  equal(option("remote", 1, false), false);
  equal(option("local", 1, true), undefined);
  equal(option("remote", 3, true), undefined);
});

test("the whole screen needs a terminal on both sides", () => {
  const term = "xterm-256color";
  equal(canFillScreen({ input: true, output: true, term }), true);
  equal(canFillScreen({ input: true, output: true, term: undefined }), true);
  equal(canFillScreen({ input: false, output: true, term }), false);
  equal(canFillScreen({ input: true, output: false, term }), false);
  equal(canFillScreen({ input: true, output: true, term: "dumb" }), false);
});

await runSuite();
