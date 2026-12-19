import { systemClock } from "../../src/clock.ts";
import { systemFiles } from "../../src/runtime/files.ts";
import type { SessionEvent } from "../../src/session/event.ts";
import { newSessionId } from "../../src/session/identity.ts";
import { History } from "../../src/storage/history.ts";
import { JsonlStore } from "../../src/storage/jsonl.ts";
import {
  closeMilliseconds,
  retryMilliseconds,
  stallMilliseconds,
} from "../../src/storage/recorder.ts";
import type { HistoryItem } from "../../src/storage/store.ts";
import { ManualClock } from "./manual-clock.ts";
import { MemoryFiles } from "./memory-files.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const started = "2026-01-01T00:00:00.000Z";
const id = "01985f00-0000-7000-8000-000000000001";

const event = (seq: number, session = id): SessionEvent => ({
  v: 1,
  session,
  seq,
  time: started,
  generation: 1,
  kind: "line",
  text: "x",
  ending: "newline",
});

/** Memory for exactly ten events. */
const ten = 10 * (256 + 2);

class Harness {
  readonly files = new MemoryFiles();
  readonly clock = new ManualClock();
  readonly store = new JsonlStore(this.files, "/h");
  /** Such as "degraded: no space left, lost 0". */
  readonly health: string[] = [];
  readonly history = new History({
    store: this.store,
    session: { id, name: "fixture", started },
    clock: this.clock,
    memoryBytes: ten,
    health: ({ state, reason, lost }) => {
      this.health.push(
        `${state}${reason === undefined ? "" : `: ${reason}`}, lost ${lost}`,
      );
    },
  });

  record(count: number): void {
    const { latest } = this.history;
    for (let seq = latest + 1; seq <= latest + count; seq++)
      this.history.record(event(seq));
  }

  stored(after = 0): Promise<string> {
    return show(this.store.read(id, after));
  }

  replay(after = 0): Promise<string> {
    return show(this.history.replay(after));
  }
}

/** Such as "1-3 | 4-6 damaged | 7-9". */
async function show(items: AsyncGenerator<HistoryItem>): Promise<string> {
  const found: { from: number; to: number; reason: string }[] = [];
  for await (const item of items) {
    const next =
      item.type === "event"
        ? { from: item.event.seq, to: item.event.seq, reason: "" }
        : { from: item.from, to: item.to, reason: ` ${item.reason}` };
    const last = found.at(-1);
    if (last?.reason === next.reason && last.to + 1 === next.from)
      last.to = next.to;
    else found.push(next);
  }
  return found.map((it) => `${it.from}-${it.to}${it.reason}`).join(" | ");
}

/** Let everything that can finish do so. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

test("every event reaches storage without being asked for", async () => {
  const harness = new Harness();
  harness.record(3);
  equal(harness.history.written, 0, "recording does not wait");
  await settle();
  equal(harness.history.written, 3);
  harness.record(2);
  await settle();
  equal(await harness.stored(), "1-5");
  equal(harness.health, []);
  equal(harness.clock.pending, 0, "no timers are left");
});

test("a replay joins storage and memory without a seam", async () => {
  const harness = new Harness();
  for (let round = 0; round < 10; round++) {
    harness.record(5);
    await settle();
  }
  equal(harness.history.latest, 50);
  for (const after of [0, 20, 39, 40, 41, 49])
    equal(await harness.replay(after), `${after + 1}-50`);
  equal(await harness.replay(50), "");
});

test("a replay is complete although memory moves on during it", async () => {
  const harness = new Harness();
  harness.record(10);
  await settle();
  const replay = harness.history.replay(0);
  equal((await replay.next()).done, false);
  // All but the first event leave memory while the reader is paused.
  for (let round = 0; round < 4; round++) {
    harness.record(5);
    await settle();
  }
  equal(await show(replay), "2-10", "it ends where it began");
});

test("a full disk loses nothing if it recovers soon", async () => {
  const harness = new Harness();
  harness.record(2);
  await settle();
  harness.files.room = 100;
  harness.record(4);
  await settle();
  equal(harness.health, ["degraded: no space left, lost 0"]);
  equal(await harness.stored(), "1-2", "no part of a record is left");
  equal(await harness.replay(), "1-6", "play and replay go on");

  // Trying again is paced by the clock, not by new events.
  let writes = 0;
  harness.files.before = (operation) => {
    if (operation === "write") writes++;
  };
  harness.record(2);
  await settle();
  equal(writes, 0);
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(writes, 1);
  equal(harness.health.length, 1, "the same failure is reported once");

  harness.files.room = 10_000;
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(harness.health.at(-1), "recording, lost 0");
  equal(await harness.stored(), "1-8");
  harness.record(1);
  await settle();
  equal(await harness.stored(), "1-9");
  equal(harness.clock.pending, 0);
});

test("the server is held back only while saving can catch up", async () => {
  const harness = new Harness();
  const isHeld = () => harness.history.room() !== undefined;
  harness.record(5);
  equal(isHeld(), false, "half of memory is free");
  harness.record(1);
  equal(isHeld(), true);
  await within(Promise.resolve(harness.history.room()), "room");
  equal([harness.history.written, isHeld()], [6, false]);

  // Once saving fails, play matters more.
  harness.files.room = 0;
  harness.record(6);
  await within(Promise.resolve(harness.history.room()), "the failure");
  equal(harness.health, ["degraded: no space left, lost 0"]);
  harness.record(6);
  equal(isHeld(), false);
  harness.files.room = 1e6;
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(harness.history.written, 18);
  harness.record(5);
  equal(isHeld(), false, "lost events are not counted for ever");
});

test("storage that hangs holds the server back only briefly", async () => {
  const harness = new Harness();
  harness.files.before = (operation) =>
    operation === "write" ? new Promise(() => undefined) : undefined;
  harness.record(6);
  const room = Promise.resolve(harness.history.room());
  await settle();
  harness.clock.advance(stallMilliseconds);
  await within(room, "room");
});

test("a long failure leaves an exact gap", async () => {
  const harness = new Harness();
  harness.record(2);
  await settle();
  harness.files.room = 0;
  harness.record(30);
  await settle();
  // Memory holds 23 to 32. The rest is gone even before storage recovers.
  equal(await harness.replay(), "1-2 | 3-22 not-recorded | 23-32");
  harness.files.room = 1e6;
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(harness.health.at(-1), "recording, lost 20");
  equal(await harness.stored(), "1-2 | 3-22 not-recorded | 23-32");
  equal(await harness.replay(), "1-2 | 3-22 not-recorded | 23-32");
});

test("storage that is unusable at the start does not stop play", async () => {
  const harness = new Harness();
  let denied = true;
  harness.files.before = (operation) => {
    if (denied && operation === "directory") throw new Error("not permitted");
  };
  harness.record(3);
  await settle();
  equal(harness.health, ["degraded: not permitted, lost 0"]);
  equal(await harness.replay(), "1-3");
  denied = false;
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(await harness.stored(), "1-3");
  equal(harness.health.at(-1), "recording, lost 0");
});

test("a partial record that cannot be removed yet is removed later", async () => {
  const harness = new Harness();
  harness.record(1);
  await settle();
  harness.files.before = (operation) => {
    if (operation === "truncate") throw new Error("busy");
  };
  harness.files.room = 100;
  harness.record(3);
  await settle();
  equal(await harness.stored(), "1-1 | 2-2 truncated");
  harness.files.room = 10_000;
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(harness.health.at(-1), "degraded: busy, lost 0");
  harness.files.before = () => undefined;
  harness.clock.advance(retryMilliseconds);
  await settle();
  equal(await harness.stored(), "1-4");
});

test("storage that hangs is reported and cannot hold up play", async () => {
  const harness = new Harness();
  const stuck = Promise.withResolvers<undefined>();
  harness.files.before = (operation) =>
    operation === "write" ? stuck.promise.then(() => undefined) : undefined;
  harness.record(2);
  await settle();
  equal(harness.health, []);
  harness.clock.advance(stallMilliseconds);
  equal(harness.health, ["degraded: storage is not responding, lost 0"]);
  harness.record(20);
  equal(await harness.replay(12), "13-22");

  const closing = harness.history.close();
  harness.clock.advance(closeMilliseconds);
  equal(await within(closing, "closing"), false);
  stuck.resolve(undefined);
  await settle();
});

test("closing writes what remains", async () => {
  const harness = new Harness();
  harness.files.room = 0;
  harness.record(3);
  await settle();
  harness.files.room = 10_000;
  equal(await within(harness.history.close(), "closing"), true);
  equal(await harness.stored(), "1-3");
  equal([harness.files.opened, harness.files.closed], [1, 1]);
  equal(harness.clock.pending, 0);
});

test("closing admits when something could not be written", async () => {
  const harness = new Harness();
  harness.files.room = 0;
  harness.record(3);
  equal(await within(harness.history.close(), "closing"), false);
  equal(harness.clock.pending, 0);
});

test("a killed kernel keeps all it confirmed and the next run is separate", async () => {
  const root = await tjs.makeTempDir("/tmp/skeria-history-XXXXXX");
  try {
    for (let run = 0; run < 3; run++) {
      const child = tjs.spawn(
        [tjs.exePath, "run", new URL(import.meta.url).pathname],
        { env: { ...tjs.env, SKERIA_TEST_WRITER: root }, stdout: "pipe" },
      );
      // It reports what is confirmed, over and over, until it is killed.
      let output = "";
      try {
        const reader = child.stdout?.getReader();
        while (reader !== undefined && confirmedIn(output) < 500) {
          const { value, done } = await within(reader.read(), "the child");
          if (done) throw new Error("the child ended early");
          output += new TextDecoder().decode(value);
        }
      } finally {
        child.kill("SIGKILL");
        await child.wait();
      }
      const confirmed = confirmedIn(output);
      equal(confirmed >= 500, true, "it made progress");
      const store = new JsonlStore(systemFiles, root);
      const sessions = await store.sessions();
      equal(sessions.length, run + 1, "each run has its own session");
      const shown = await show(store.read(sessions.at(-1)?.id ?? "", 0));
      const [, last] = /^1-(\d+)( \| \d+-\d+ truncated)?$/.exec(shown) ?? [];
      equal(Number(last) >= confirmed, true, `${shown}, after ${confirmed}`);
    }
  } finally {
    await tjs.remove(root);
  }
});

/** The number on the last whole line, or 0. */
const confirmedIn = (output: string) => Number(output.split("\n").at(-2) ?? 0);

/** The killed process: record as fast as possible and report progress. */
async function writeForever(root: string): Promise<never> {
  const session = newSessionId(Date.now());
  const history = new History({
    store: new JsonlStore(systemFiles, root),
    session: { id: session, name: "killed", started },
    clock: systemClock,
    health: ({ reason }) => {
      throw new Error(reason);
    },
  });
  for (let seq = 1; ; seq++) {
    history.record(event(seq, session));
    if (seq % 50 !== 0) continue;
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
    console.log(history.written);
  }
}

const root = tjs.env["SKERIA_TEST_WRITER"];
if (root !== undefined) await writeForever(root);
else await runSuite();
