import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startGame } from "../examples/practice-game.ts";
import { world } from "./world.ts";

function example(
  t: TestContext,
  root: string,
  file: string,
  ...args: string[]
) {
  const child = spawn(process.execPath, [
    resolve(import.meta.dirname, "../examples", file),
    join(root, "run/skeria/demo.sock"),
    ...args,
  ]);
  t.after(() => child.kill());
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    output += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    errors += text;
  });
  const exited = once(child, "close", {
    signal: AbortSignal.timeout(15_000),
  }) as Promise<[number | null, string | null]>;
  void exited.catch(() => undefined);
  return {
    child,
    output: () => output,
    async until(wanted: RegExp, offset = 0) {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const match = wanted.exec(output.slice(offset));
        if (match !== null) return match;
        assert.ok(
          child.exitCode === null && Date.now() < deadline,
          `no ${wanted} in ${JSON.stringify({ output, errors })}`,
        );
        await sleep(10);
      }
    },
    async exits() {
      const [code] = await exited;
      assert.equal(code, 0, errors);
      return output;
    },
  };
}

test("the annotation example ties a live and replayed annotation to a journal line", async (t) => {
  const game = await startGame(0);
  t.after(game.close);
  const { root, start, follow, ok } = await world(t);
  const { session } = await start("demo", `${game.port}`);
  const viewer = follow("tail", "demo", "--json");
  await viewer.until("Welcome to the practice game.");
  const target = viewer
    .output()
    .split("\n")
    .map(
      (line) =>
        /"seq":(\d+).*"text":"Welcome to the practice game\."/.exec(line)?.[1],
    )
    .find((seq) => seq !== undefined);
  assert.ok(target);
  const watcher = example(t, root, "annotation-client.ts");
  await watcher.until(/Live\./);
  const author = example(
    t,
    root,
    "annotation-client.ts",
    target,
    "line.label",
    '"welcome"',
  );
  const output = await author.exits();
  const [, seq] =
    new RegExp(`Annotated #${target} at #(\\d+)`).exec(output) ?? [];
  assert.ok(seq);
  await watcher.until(
    new RegExp(`Annotation #${seq} on #${target}.*\\[line.label\\]: "welcome"`),
  );
  const late = example(t, root, "annotation-client.ts");
  await late.until(new RegExp(`Replay #${seq} on #${target}`));
  await late.until(/Live\./);
  await ok("stop", "demo");
  await Promise.all([watcher.exits(), late.exits()]);
  const history = await ok("replay", session, "--json");
  assert.match(
    history,
    new RegExp(`"kind":"annotation".*"target":${target}\\b`),
  );
});
