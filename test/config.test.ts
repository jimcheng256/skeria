/* The configuration file, as the packaged program reads it. */
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { world } from "./world.ts";

/** A world with a configuration file that says this. */
async function withConfig(t: TestContext, text: (port: string) => string) {
  const it = await world(t);
  const folder = join(it.root, "config", "skeria");
  await mkdir(folder, { recursive: true });
  const path = join(folder, "config.toml");
  await writeFile(path, text(it.port));
  return { ...it, path };
}

test("a game in the file starts by its name", async (t) => {
  const it = await withConfig(
    t,
    (port) => `[games.demo]\nhost = "127.0.0.1"\nport = ${port}\n`,
  );
  const started = await it.run("start", "demo", "--json");
  assert.equal(started.code, 0, started.stderr);
  const { session } = JSON.parse(started.stdout) as { session: string };
  await it.connection();
  const status = await it.status();
  assert.equal(status.session, session);
  assert.equal(status.host, "127.0.0.1");
  assert.equal(String(status.port), it.port);
  assert.equal((await it.ok("stop", "demo")).length > 0, true);
});

test("a host and port given in full override the file", async (t) => {
  const it = await withConfig(
    t,
    () => `[games.demo]\nhost = "127.0.0.1"\nport = 1\n`,
  );
  const started = await it.run("start", "demo", "127.0.0.1", it.port);
  assert.equal(started.code, 0, started.stderr);
  assert.equal(String((await it.status()).port), it.port);
  await it.ok("stop", "demo");
});

test("a name that is not in the file says where the file is", async (t) => {
  const it = await withConfig(t, () => "# no games yet\n");
  const result = await it.run("start", "demo");
  assert.equal(result.code, 1);
  assert.equal(
    result.stderr,
    `ske: "demo" is not a game in ${it.path}. Add it there, or give its host and port: ske start demo HOST PORT\n`,
  );
});

test("without a file, a name alone is not enough", async (t) => {
  const it = await world(t);
  const result = await it.run("start", "demo");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /"demo" is not a game in .*config\.toml/);
});

test("two words are a mistake", async (t) => {
  const it = await world(t);
  const result = await it.run("start", "demo", "127.0.0.1");
  assert.deepEqual(
    [result.code, result.stderr.split("\n")[0]],
    [64, "ske: expected NAME, or NAME HOST PORT"],
  );
});

test("a broken file is reported with its line, and other commands still work", async (t) => {
  const it = await withConfig(
    t,
    (port) => `[games.demo]\nhost = "127.0.0.1"\nport = = ${port}\n`,
  );
  const result = await it.run("start", "demo");
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    new RegExp(`^ske: ${it.path}: line 3, column \\d+: .+\\n$`),
  );
  assert.equal((await it.run("list")).code, 0);
  assert.equal((await it.run("list", "--all")).code, 0);
});

test("a mistake in a game names the game and the key", async (t) => {
  const it = await withConfig(
    t,
    () => `[games.demo]\nhost = "127.0.0.1"\nport = 70000\n`,
  );
  const result = await it.run("start", "demo");
  assert.equal(
    result.stderr,
    `ske: ${it.path}: games.demo.port must be a number from 1 to 65535\n`,
  );
});

test("only one file in src uses the TOML package", async () => {
  const users: string[] = [];
  const look = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await look(path);
      else if (
        entry.name.endsWith(".ts") &&
        (await readFile(path, "utf8")).includes("smol-toml")
      )
        users.push(path);
    }
  };
  await look("src");
  assert.deepEqual(users, [join("src", "config", "toml.ts")]);
});
