import type { SessionEvent } from "../../src/session/event.ts";
import { newSessionId } from "../../src/session/identity.ts";
import { JsonlStore } from "../../src/storage/jsonl.ts";
import type { HistoryItem } from "../../src/storage/store.ts";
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
    await writer.close();
    equal((await read(store, 3)).join(" "), "4 5 6 7 8 9");
    equal(await store.sessions(), [info]);
    const directory = `${root}/new/history/${id}`;
    equal((await tjs.stat(directory)).mode & 0o777, 0o700);
    const [name] = await systemFiles.list(directory);
    equal((await tjs.stat(`${directory}/${name ?? ""}`)).mode & 0o777, 0o600);
  } finally {
    await tjs.remove(root);
  }
});

await runSuite();
