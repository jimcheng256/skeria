import { systemFiles } from "../../src/runtime/files.ts";
import { LogFile } from "../../src/runtime/log-file.ts";
import { equal, runSuite, test } from "./suite.ts";

const read = async (path: string) =>
  new TextDecoder().decode(await tjs.readFile(path));

async function withFolder(run: (root: string) => Promise<void>) {
  const root = await tjs.makeTempDir("/tmp/skeria-log-XXXXXX");
  try {
    await run(root);
  } finally {
    await tjs.remove(root);
  }
}

async function logOnce(path: string, line: string) {
  const log = await LogFile.open(path, 100);
  log.write(line);
  await log.close();
}

test("a log is set aside only when it is over the limit", () =>
  withFolder(async (root) => {
    const path = `${root}/demo.log`;
    await logOnce(path, "first");
    equal((await read(path)).endsWith(" first\n"), true);

    await tjs.writeFile(path, "a".repeat(100));
    await logOnce(path, "second");
    equal(/^a{100}\S+ \d+ second\n$/.test(await read(path)), true);
    equal(await systemFiles.list(root), ["demo.log"]);

    // Now it is over the limit. Each time, the copy before is replaced.
    for (const old of ["a", "b"]) {
      await tjs.writeFile(path, old.repeat(101));
      await logOnce(path, "new");
      equal(/^\S+ \d+ new\n$/.test(await read(path)), true);
      equal(await read(`${path}.old`), old.repeat(101));
    }
    equal((await systemFiles.list(root)).length, 2);
  }));

test("a log that cannot be set aside goes on", () =>
  withFolder(async (root) => {
    const path = `${root}/demo.log`;
    await tjs.writeFile(path, "a".repeat(101));
    await tjs.makeDir(`${path}.old/full`, { recursive: true });
    await logOnce(path, "more");
    const text = await read(path);
    equal(/^a{101}\S+ \d+ cannot set the old log aside: .+\n/.test(text), true);
    equal(text.endsWith(" more\n"), true);
  }));

test("folders are made with their parents, and may exist already", () =>
  withFolder(async (root) => {
    for (const path of ["a/b/c", "a/b/c", "a/d"])
      await systemFiles.ensureDirectory(`${root}/${path}`);
    equal((await systemFiles.list(`${root}/a`)).sort(), ["b", "d"]);
    equal((await tjs.stat(`${root}/a/b`)).mode & 0o777, 0o700);
    await tjs.writeFile(`${root}/file`, "");
    let message = "";
    try {
      await systemFiles.ensureDirectory(`${root}/file/x`);
    } catch (error) {
      message = (error as Error).message;
    }
    equal(message.startsWith("ENOTDIR"), true, message);
  }));

await runSuite();
