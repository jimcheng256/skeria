import type { SessionEvent } from "../../src/session/event.ts";
import { newSessionId } from "../../src/session/identity.ts";
import { JsonlStore } from "../../src/storage/jsonl.ts";
import type { HistoryItem, SessionClaim } from "../../src/storage/store.ts";
import { systemFiles } from "../../src/runtime/files.ts";
import { MemoryFiles } from "./memory-files.ts";
import { equal, runSuite, test } from "./suite.ts";

const id = "01985f00-0000-7000-8000-000000000001";
const info = { id, name: "fixture", started: "2026-01-01T00:00:00.000Z" };
const path = `/h/${id}/000000000001.jsonl`;

const event = (seq: number, text = `line ${seq}`): SessionEvent => ({
  v: 1,
  session: id,
  seq,
  time: "2026-01-01T00:00:00.000Z",
  generation: 1,
  kind: "line",
  text,
  ending: "newline",
});
const item = (seq: number, text?: string): HistoryItem => ({
  type: "event",
  event: event(seq, text),
});

/** Events 1 to `count`, one append each, and what is needed to change them. */
async function stored(count: number, fileBytes?: number) {
  const files = new MemoryFiles();
  const store = new JsonlStore(files, "/h", fileBytes);
  const writer = store.create(info);
  for (let seq = 1; seq <= count; seq++) await writer.append([item(seq)]);
  await writer.close();
  const edit = (change: (text: string) => string) => {
    const text = new TextDecoder().decode(files.bytes(path));
    files.contents.set(path, new TextEncoder().encode(change(text)));
  };
  return { files, store, edit };
}

/** Such as "3", or "4-6 damaged" for a gap. */
async function read(store: JsonlStore, after = 0, through?: number) {
  const found: string[] = [];
  for await (const it of store.read(id, after, through))
    found.push(
      it.type === "event"
        ? `${it.event.seq}`
        : `${it.from}-${it.to} ${it.reason}`,
    );
  return found;
}

async function failure(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    return (error as Error).message;
  }
  return "no error";
}

test("events come back exactly as they went in", async () => {
  const files = new MemoryFiles();
  const store = new JsonlStore(files, "/h");
  const writer = store.create(info);
  const texts = [
    "Café 😀",
    'a "quote" \\ and\ta tab',
    "\u001b[32mgreen\u001b[0m",
    "line\nbreak \u2028 \0",
    "\ufffd",
    "\ud800 alone",
    "",
  ];
  await writer.append(texts.map((text, index) => item(index + 1, text)));
  const found: unknown[] = [];
  for await (const it of store.read(id, 0)) found.push(it);
  equal(
    found,
    texts.map((text, index) => item(index + 1, text)),
  );
});

test("a cursor finds its place in any file", async () => {
  const { files, store } = await stored(20, 400);
  equal((await files.list(`/h/${id}`)).length > 5, true, "several files");
  equal([files.opened, files.closed], [files.contents.size, files.opened]);
  const all = Array.from({ length: 20 }, (_, index) => `${index + 1}`);
  for (let after = 0; after <= 20; after++)
    for (let through = after; through <= 20; through++)
      equal(await read(store, after, through), all.slice(after, through));
  equal(await read(store, 7), all.slice(7));
  // It does not read through the files before that place.
  let opened = 0;
  files.before = (operation) => {
    if (operation === "read") opened++;
  };
  equal(await read(store, 19), ["20"]);
  equal(opened, 1);
});

test("a gap in the record is returned, clipped to the request", async () => {
  const files = new MemoryFiles();
  const store = new JsonlStore(files, "/h");
  await store
    .create(info)
    .append([
      item(1),
      { type: "gap", from: 2, to: 6, reason: "not-recorded" },
      item(7),
    ]);
  equal(await read(store), ["1", "2-6 not-recorded", "7"]);
  equal(await read(store, 3, 5), ["4-5 not-recorded"]);
  equal(await read(store, 4), ["5-6 not-recorded", "7"]);
});

test("a file cut anywhere reports where it was cut", async () => {
  const { files, store } = await stored(4);
  const whole = files.bytes(path);
  // Where each line ends, counting its newline. The header comes first.
  const ends = [...whole].flatMap((byte, at) => (byte === 10 ? [at + 1] : []));
  for (let size = 0; size <= whole.length; size++) {
    files.contents.set(path, whole.slice(0, size));
    const complete = Math.max(0, ends.filter((end) => end <= size).length - 1);
    const wanted = ["1", "2", "3", "4"].slice(0, complete);
    if (size > 0 && !ends.includes(size))
      wanted.push(`${complete + 1}-${complete + 1} truncated`);
    equal(await read(store), wanted, `${size} bytes`);
  }
});

test("damage inside a file is confined and reported", async () => {
  const spoil = async (change: (text: string) => string, after?: number) => {
    const { store, edit } = await stored(6);
    edit(change);
    return read(store, after);
  };
  equal(await spoil((text) => text.replace('"line 3"', '"line 3')), [
    "1",
    "2",
    "3-3 damaged",
    "4",
    "5",
    "6",
  ]);
  const lines = (from: number, to: number, put: string) => (text: string) => {
    const all = text.split("\n");
    all.splice(from, to - from + 1, put);
    return all.join("\n");
  };
  // Two events run together, or lost with no trace but their numbers.
  equal(await spoil(lines(2, 4, "\0\0\0")), ["1", "2-4 damaged", "5", "6"]);
  equal(await spoil(lines(2, 4, "{}"), 2), ["3-4 damaged", "5", "6"]);
  // At the end only the number of lines shows how much is missing.
  equal(await spoil(lines(5, 6, "x\ny")), ["1", "2", "3", "4", "5-6 damaged"]);
  equal(await spoil(lines(5, 6, "x\ny"), 5), ["6-6 damaged"]);
  // Damage to the header, or to something already passed, loses no events.
  equal((await spoil(lines(0, 0, "x"))).length, 6);
  equal(await spoil(lines(1, 1, "x"), 5), ["6"]);
});

test("invalid UTF-8 counts as damage, not as changed text", async () => {
  const { files, store } = await stored(3);
  const bytes = files.bytes(path);
  const text = new TextDecoder().decode(bytes);
  bytes[text.indexOf("line 2")] = 0xe2;
  equal(await read(store), ["1", "2-2 damaged", "3"]);
});

test("a missing file is a gap", async () => {
  const { files, store } = await stored(20, 400);
  const names = (await files.list(`/h/${id}`)).sort();
  const firsts = names.map((name) => Number.parseInt(name, 10));
  files.contents.delete(`/h/${id}/${names[0] ?? ""}`);
  files.contents.delete(`/h/${id}/${names[3] ?? ""}`);
  const gaps = (await read(store)).filter((it) => it.includes("damaged"));
  equal(gaps, [
    `1-${(firsts[1] ?? 0) - 1} damaged`,
    `${firsts[3] ?? 0}-${(firsts[4] ?? 0) - 1} damaged`,
  ]);
  files.contents.delete(`/h/${id}/${names.at(-1) ?? ""}`);
  const last = `${firsts.at(-1) ?? 0}-20 damaged`;
  equal((await read(store, 0, 20)).at(-1), last);
});

test("a record from another session is not returned", async () => {
  const { store, edit } = await stored(3);
  const other = id.replace(/1$/, "2");
  edit((text) => {
    const lines = text.split("\n");
    lines[2] = (lines[2] ?? "").replace(id, other);
    return lines.join("\n");
  });
  equal(await read(store), ["1", "2-2 damaged", "3"]);
});

test("a newer format is refused rather than misread", async () => {
  const { store, edit } = await stored(1);
  edit((text) => text.replace('"v":1', '"v":2'));
  equal(await failure(() => read(store)), "unsupported history version 2");
});

test("sessions are listed oldest first, even with a damaged header", async () => {
  const { files, store, edit } = await stored(1);
  const second = { ...info, id: id.replace(/1$/, "2"), name: "Second" };
  await store.create(second).append([item(1)]);
  files.directories.add("/h/not-a-session");
  equal(await store.sessions(), [info, second]);
  edit((text) => `x${text}`);
  equal(await store.sessions(), [{ id }, second]);
  equal(await new JsonlStore(files, "/none").sessions(), []);
});

test("an ID that was used before cannot be written to again", async () => {
  const { files, store } = await stored(3);
  const before = files.bytes(path);
  const reason = await failure(() => store.create(info).append([item(1)]));
  equal(reason, `/h/${id} exists`);
  equal([...files.bytes(path)], [...before]);
});

/** Claim a session that is free. */
async function claimed(store: JsonlStore, session = id): Promise<SessionClaim> {
  const claim = await store.claim(session);
  if (typeof claim === "string") throw new Error(claim);
  return claim;
}

test("the size of a session counts all of its files", async () => {
  const { files, store } = await stored(20, 400);
  const sizes = [...files.contents.values()].map((it) => it.length);
  equal(
    await store.size(id),
    sizes.reduce((sum, size) => sum + size, 0),
  );
  equal(await store.size(id.replace(/1$/, "2")), 0);
});

test("a session can be claimed only when nobody is recording it", async () => {
  const files = new MemoryFiles();
  const store = new JsonlStore(files, "/h");
  const writer = store.create(info);
  equal(await store.claim(id), "unknown", "nothing is stored yet");
  await writer.append([item(1)]);
  equal(await store.claim(id), "in-use");
  await writer.append([item(2)]);
  await writer.close();
  const claim = await claimed(store);
  equal(await store.claim(id), "in-use", "claimed already");
  claim.release();
  equal(await read(store), ["1", "2"], "releasing changes nothing");
  (await claimed(store)).release();
  equal(await store.claim("../h"), "unknown");
});

test("a writer gives up its lock even if closing the file fails", async () => {
  const files = new MemoryFiles();
  const store = new JsonlStore(files, "/h");
  const writer = store.create(info);
  await writer.append([item(1)]);
  files.before = (operation) => {
    if (operation === "close") throw new Error("no");
  };
  equal(await failure(() => writer.close()), "no");
  equal(files.held.size, 0);
});

test("recording recovers when its lock cannot be taken at first", async () => {
  const files = new MemoryFiles();
  const store = new JsonlStore(files, "/h");
  const writer = store.create(info);
  files.before = (operation) => {
    if (operation === "lock") throw new Error("disk full");
  };
  equal(await failure(() => writer.append([item(1)])), "disk full");
  files.before = () => undefined;
  // Someone claims the empty session, and then removes it.
  const claim = await claimed(store);
  equal(await failure(() => writer.append([item(1)])), `/h/${id} is in use`);
  await claim.remove();
  equal(await store.has(id), false);
  equal(
    await failure(() => writer.append([item(1)])),
    `/h/${id} does not exist`,
  );
  await writer.append([item(1)]);
  equal(await read(store), ["1"]);
  equal(await store.claim(id), "in-use");
});

test("removing a session leaves the others alone", async () => {
  const { files, store } = await stored(20, 400);
  const second = { ...info, id: id.replace(/1$/, "2") };
  const writer = store.create(second);
  await writer.append([item(1)]);
  await writer.close();
  await (await claimed(store)).remove();
  equal(await store.sessions(), [second]);
  equal([...files.directories], ["/h", `/h/${second.id}`]);
  equal([...files.contents.keys()], [`/h/${second.id}/000000000001.jsonl`]);
  equal(files.held.size, 0);
  equal(await store.claim(id), "unknown");
});

test("a removal interrupted at any step never leaves half a session", async () => {
  const steps = ["rename", "remove", "remove", "remove", "remove"];
  for (let stopAt = 0; stopAt < steps.length; stopAt++) {
    const { files, store } = await stored(6, 400);
    const before = await read(store);
    equal((await files.list(`/h/${id}`)).length, 3);
    const other = { ...info, id: id.replace(/1$/, "2") };
    const writer = store.create(other);
    await writer.append([item(1)]);
    await writer.close();
    let step = 0;
    files.before = (operation) => {
      if (operation !== "rename" && operation !== "remove") return;
      equal(operation, steps[step]);
      if (step++ === stopAt) throw new Error("stopped");
    };
    const claim = await claimed(store);
    equal(await failure(() => claim.remove()), "stopped");
    files.before = () => undefined;
    equal(files.held.size, 0);
    const isWhole = stopAt === 0;
    equal(await store.has(id), isWhole);
    if (isWhole) equal(await read(store), before);
    // The next removal clears up, whichever session it is for.
    await (await claimed(store, other.id)).remove();
    equal(await store.sessions(), isWhole ? [info] : []);
    equal(
      [...files.directories],
      isWhole ? ["/h", `/h/${id}`] : ["/h"],
      `stopped at step ${stopAt}`,
    );
  }
});

test("a removal leaves one that is still going on to finish by itself", async () => {
  const { files, store } = await stored(1);
  const other = { ...info, id: id.replace(/1$/, "2") };
  const writer = store.create(other);
  await writer.append([item(1)]);
  await writer.close();
  const first = await claimed(store);
  const second = await claimed(store, other.id);
  const pause = Promise.withResolvers<undefined>();
  const paused = Promise.withResolvers<undefined>();
  files.before = async (operation, at) => {
    if (operation !== "remove" || !at.includes(id)) return;
    paused.resolve(undefined);
    await pause.promise;
  };
  const going = first.remove();
  await paused.promise;
  await second.remove();
  equal([...files.directories], ["/h", `/h/.removing-${id}`]);
  pause.resolve(undefined);
  await going;
  equal([...files.directories], ["/h"]);
});

test("a session removed while being claimed or listed is simply gone", async () => {
  const { files, store } = await stored(1);
  const directory = `/h/${id}`;
  files.before = (operation) => {
    if (operation !== "lock") return;
    files.directories.delete(directory);
    files.contents.clear();
  };
  equal(await store.claim(id), "unknown");

  // It goes after the lock file was opened but before the lock was taken.
  const late = await stored(1);
  const lock = late.files.lock.bind(late.files);
  late.files.lock = async (at) => {
    const taken = await lock(at);
    late.files.directories.delete(directory);
    return taken;
  };
  equal(await late.store.claim(id), "unknown");
  equal(late.files.held.size, 0);

  const again = await stored(1);
  again.files.before = (operation) => {
    if (operation !== "read") return;
    again.files.directories.delete(directory);
    again.files.contents.clear();
  };
  equal(await again.store.sessions(), []);
});

test("a damaged session can be removed", async () => {
  const { files, store, edit } = await stored(3);
  edit(() => "x");
  files.contents.set(`/h/${id}/unexpected`, new Uint8Array(3));
  equal(await store.sessions(), [{ id }]);
  await (await claimed(store)).remove();
  equal([...files.directories, ...files.contents.keys()], ["/h"]);
});

test("session IDs are UUIDv7 in order of time", () => {
  const now = Date.UTC(2026, 11, 19);
  const made = [now, now + 1, now + 2 ** 33].map(newSessionId);
  equal([...made].sort(), made);
  for (const one of made)
    equal(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/.test(one), true, one);
  equal(
    Number.parseInt((made[0] ?? "").replace("-", "").slice(0, 12), 16),
    now,
  );
  equal(newSessionId(now) === newSessionId(now), false);
});

test("real files are private and survive a round trip", async () => {
  const root = await tjs.makeTempDir("/tmp/skeria-storage-XXXXXX");
  try {
    const store = new JsonlStore(systemFiles, `${root}/new/history`, 400);
    const writer = store.create(info);
    for (let seq = 1; seq <= 9; seq++) await writer.append([item(seq, "é")]);
    equal(await store.claim(id), "in-use");
    await writer.close();
    equal((await read(store, 3)).join(" "), "4 5 6 7 8 9");
    equal(await store.sessions(), [info]);
    const directory = `${root}/new/history/${id}`;
    equal((await tjs.stat(directory)).mode & 0o777, 0o700);
    const names = (await systemFiles.list(directory)).sort();
    let total = 0;
    for (const name of names) {
      const { mode, size } = await tjs.stat(`${directory}/${name}`);
      equal(mode & 0o777, 0o600, name);
      total += size;
    }
    equal([names.length > 2, names.at(-1)], [true, "lock"]);
    equal(await store.size(id), total);

    // A subfolder, and what a removal left behind when it was killed.
    await tjs.makeDir(`${directory}/extra/deep`, { recursive: true });
    const left = `${root}/new/history/.removing-${id.replace(/1$/, "2")}`;
    await tjs.makeDir(left);
    await tjs.writeFile(`${left}/000000000001.jsonl`, "x");
    const claim = await claimed(store);
    equal(await store.claim(id), "in-use");
    await claim.remove();
    equal(await systemFiles.list(`${root}/new/history`), []);
    // Releasing again must not close a file that was opened since.
    const file = await tjs.open(`${root}/open`, "w");
    claim.release();
    await file.write(new Uint8Array(1));
    await file.close();
    await systemFiles.remove(`${root}/nothing`);
    equal(await systemFiles.size(`${root}/nothing`), 0);
  } finally {
    await tjs.remove(root);
  }
});

await runSuite();
