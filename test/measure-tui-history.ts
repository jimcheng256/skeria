/* Run after building: node --test test/measure-tui-history.ts */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { locate } from "../src/runtime/locations.ts";
import { PretendTerminal } from "./pretend-terminal.ts";
import { ske, world } from "./world.ts";

const older = "\x1b[111;6u";
const top = "\x1b[1;5H";
const bottom = "\x1b[1;5F";
const fixtureLines = 20_000;
const cap = 10_000;
const player = process.env["SKERIA_MEASURE_TUI"] ?? ske;
const mode = process.env["SKERIA_MEASURE_MODE"] ?? "off";
const insertionPolicy = process.env["SKERIA_MEASURE_INSERTION"];
assert.ok(
  mode === "off" || mode === "backfill-at-top" || mode === "backfill-all",
);
assert.ok(
  insertionPolicy === undefined ||
    insertionPolicy === "immediate" ||
    insertionPolicy === "deferred",
);

interface Page {
  readonly requested: number;
  readonly received: number;
  readonly before: number;
  readonly nextBefore: number;
  readonly items: number;
  show(): number;
}

/** Time the wire reply before letting it through to the pretend terminal. */
async function timedSocket(t: TestContext, source: string, target: string) {
  let waiting: PromiseWithResolvers<Page> | undefined;
  let requested: number | undefined;
  const server = createServer((client) => {
    const kernel = connect(source);
    const close = () => {
      kernel.destroy();
      client.destroy();
    };
    client.on("error", close).on("close", close);
    kernel.on("error", close).on("close", close);
    t.after(close);
    createInterface({ input: client }).on("line", (text: string) => {
      const message = JSON.parse(text) as { op: string };
      if (message.op === "history") requested = performance.now();
      kernel.write(`${text}\n`);
    });
    createInterface({ input: kernel }).on("line", (text: string) => {
      const message = JSON.parse(text) as {
        type: string;
        before: number;
        nextBefore: number;
        items: unknown[];
      };
      if (message.type !== "history") {
        client.write(`${text}\n`);
        return;
      }
      assert.ok(waiting !== undefined && requested !== undefined);
      waiting.resolve({
        requested,
        received: performance.now(),
        before: message.before,
        nextBefore: message.nextBefore,
        items: message.items.length,
        show() {
          client.write(`${text}\n`);
          return performance.now();
        },
      });
      waiting = undefined;
      requested = undefined;
    });
  });
  server.listen(target);
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  return () => {
    assert.equal(waiting, undefined);
    waiting = Promise.withResolvers<Page>();
    return waiting.promise;
  };
}

function rss(pid: number): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile("/bin/ps", ["-o", "rss=", "-p", String(pid)], (error, output) => {
      if (error !== null)
        reject(new Error("could not sample TUI RSS", { cause: error }));
      else resolve(Number(output) / 1024);
    });
  });
}

function stats(samples: readonly number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p: number) =>
    Number(sorted[Math.ceil(p * sorted.length) - 1]?.toFixed(1));
  return { n: sorted.length, p50: quantile(0.5), p95: quantile(0.95) };
}

const workloads = [
  { name: "plain", words: 11, styled: false },
  { name: "styled", words: 4, styled: true },
  { name: "wrapped styled", words: 38, styled: true },
] as const;

for (const { name, words, styled } of workloads) {
  test(name, { timeout: 90_000 }, async (t) => {
    const fixture = await world(t);
    await fixture.start();
    const game = await fixture.connection();
    game.setEncoding("utf8");
    const text = "the road ".repeat(words).trimEnd();
    for (let first = 1; first <= fixtureLines; first += 500) {
      const batch = Array.from({ length: 500 }, (_, offset) => {
        const seq = String(first + offset).padStart(5, "0");
        return `road-${seq} ${styled ? `\x1b[31m${text}\x1b[0m` : text}\r\n`;
      });
      if (!game.write(batch.join(""))) await once(game, "drain");
      while ((await fixture.status()).written < first + 500) await sleep(10);
    }
    const env = { ...fixture.env, XDG_RUNTIME_DIR: `${fixture.root}/proxy` };
    const target = locate(env, fixture.home).runtime;
    await mkdir(target, { recursive: true });
    const source = locate(fixture.env, fixture.home).runtime;
    const nextPage = await timedSocket(
      t,
      `${source}/demo.sock`,
      `${target}/demo.sock`,
    );
    const screen = new PretendTerminal(t, fixture.root, env, [
      player,
      "play",
      "demo",
    ]);
    await screen.ready("road-20000");
    await screen.until("in control");
    // At this point the initial subscription has loaded the last 1,000 lines.
    await sleep(150);
    const pid = screen.pid;
    const beforeRss = await rss(pid);
    const peakSamples = [beforeRss];
    const render = { baseline: [] as number[], paging: [] as number[] };
    const keys = { baseline: [] as number[], paging: [] as number[] };
    const commands = { baseline: [] as number[], paging: [] as number[] };
    const fetch = {
      memory: [] as number[],
      disk: [] as number[],
      crossing: [] as number[],
    };
    const insert = {
      memory: [] as number[],
      disk: [] as number[],
      crossing: [] as number[],
    };
    const triggerDelays: number[] = [];
    const overlap = {
      output: [] as number[],
      draft: [] as number[],
      command: [] as number[],
      insert: [] as number[],
    };
    // Each initialized line costs this much in the kernel's memory journal.
    const cost = 256 + 2 * (11 + text.length) + (styled ? 3 * 200 : 0);
    let liveEvents = 0;
    let pages = 0;
    let retained = 1000;

    async function probe(mode: "baseline" | "paging", index: number) {
      const output = `fixture output ${mode} ${index}`;
      const command = `look ${mode} ${index}`;
      screen.type(bottom);
      const seen = performance.now();
      game.write(`${output}\r\n`);
      await screen.until(output);
      render[mode].push(performance.now() - seen);
      const typed = performance.now();
      screen.type(command);
      await screen.until(command);
      keys[mode].push(performance.now() - typed);
      const reply = once(game, "data");
      const submitted = performance.now();
      screen.type("\r");
      assert.equal((await reply)[0], `${command}\r\n`);
      commands[mode].push(performance.now() - submitted);
      await screen.until(`> ${command}`);
      liveEvents += 2;
      retained += 2;
    }

    /** Release the buffered wire reply in the same turn as output and input. */
    async function probeInsertion(page: Page, index: number): Promise<number> {
      const command = `overlap command ${index}`;
      const last = `end of live burst ${index}`;
      screen.type(bottom);
      screen.type(command);
      await screen.until(command);
      const started = performance.now();
      const burst = Array.from(
        { length: 39 },
        () => `${styled ? `\x1b[31m${text}\x1b[0m` : text}\r\n`,
      );
      game.write(burst.join("") + `${last}\r\n`);
      const draft = index % 2 === 0;
      const received = draft ? undefined : once(game, "data");
      const delivered = page.show();
      screen.type(draft ? "!" : "\r");
      await Promise.all([
        screen.until(last).then(() => {
          overlap.output.push(performance.now() - started);
        }),
        draft
          ? screen.until(`${command}!`).then(() => {
              overlap.draft.push(performance.now() - delivered);
            })
          : received?.then(([wire]) => {
              assert.equal(wire, `${command}\r\n`);
              overlap.command.push(performance.now() - delivered);
            }),
      ]);
      if (draft) screen.type("\x03");
      else await screen.until(`> ${command}`);
      if (insertionPolicy === "deferred")
        await screen.until("waiting to insert older history");
      liveEvents += draft ? 40 : 41;
      retained += draft ? 40 : 41;
      return delivered;
    }

    for (let index = 0; index < 8; index++) await probe("baseline", index);
    const timedAt = performance.now();
    let lastDelivery = timedAt;
    while (retained < cap && (insertionPolicy === undefined || pages < 24)) {
      const pending = nextPage();
      let triggered = lastDelivery;
      if (mode !== "backfill-all") {
        triggered = performance.now();
        screen.type(top);
        await screen.until("scrolled back");
        if (mode === "off") {
          triggered = performance.now();
          screen.type(older);
        }
      } else if (pages === 0) {
        // Each pulse lands before the previous idle deadline. The page must
        // wait until the final key, even though the tail has already settled.
        await sleep(300);
        game.write("fixture idle tail");
        await screen.until("fixture idle tail");
        await sleep(250);
        screen.type("fixture idle draft");
        await screen.until("fixture idle draft");
        triggered = performance.now();
        screen.type("\x03");
        await screen.until(
          () => !screen.has("fixture idle draft"),
          "draft cleared",
        );
      }
      await screen.until("loading older history");
      if (insertionPolicy === undefined && pages < 8)
        await probe("paging", pages);
      const page = await pending;
      assert.equal(page.items > 0, true);
      triggerDelays.push(page.requested - triggered);
      if (mode === "backfill-all")
        assert.ok(
          page.requested - triggered >= 500,
          "the idle interval elapsed",
        );
      const newestInMemory = Math.floor(
        (4 * 1024 ** 2 - liveEvents * 400) / cost,
      );
      // Leave a margin around the estimated seam. The reader scans up to
      // 2,000 positions even when the reply only holds the newest 200.
      const seam = fixtureLines + 2 - newestInMemory;
      const location =
        page.before - 2000 > seam + 200
          ? "memory"
          : page.before < seam - 200
            ? "disk"
            : "crossing";
      fetch[location].push(page.received - page.requested);
      const delivered =
        insertionPolicy === undefined
          ? page.show()
          : await probeInsertion(page, pages);
      lastDelivery = delivered;
      await screen.until(
        () =>
          !screen.has("loading older history") &&
          !screen.has("waiting to insert older history"),
        "page displayed",
      );
      insert[location].push(performance.now() - delivered);
      if (insertionPolicy !== undefined)
        overlap.insert.push(performance.now() - delivered);
      retained = Math.min(cap, retained + page.items);
      peakSamples.push(await rss(pid));
      pages++;
    }
    const capElapsed = performance.now() - timedAt;
    if (insertionPolicy !== undefined) {
      screen.type("\x03");
      console.log(
        JSON.stringify({
          workload: name,
          mode,
          insertionPolicy,
          pages,
          elapsedMs: Math.round(capElapsed),
          peakRssMiB: Math.max(...peakSamples),
          outputMs: stats(overlap.output),
          draftMs: stats(overlap.draft),
          commandMs: stats(overlap.command),
          replyToInsertionMs: stats(overlap.insert),
        }),
      );
      return;
    }
    await screen.until("scrollback is full");
    await sleep(150);
    const capRss = await rss(pid);
    screen.type(bottom);
    const evict = Array.from(
      { length: 500 },
      (_, index) => `more output ${index}\r\n`,
    );
    game.write(evict.join(""));
    await screen.until("more output 499");
    await sleep(150);
    const evictedRss = await rss(pid);
    screen.type(top);
    await screen.until("scrolled back");
    screen.type(older);
    await screen.until("scrollback is full");
    console.log(
      JSON.stringify({
        workload: name,
        mode,
        pages,
        retained,
        capElapsedMs: Math.round(capElapsed),
        firstTriggerMs: Number(triggerDelays[0]?.toFixed(1)),
        triggerMs: stats(triggerDelays),
        rssMiB: {
          before: beforeRss,
          peakSampled: Math.max(...peakSamples, capRss, evictedRss),
          cap: capRss,
          evicted: evictedRss,
        },
        liveOutputMs: {
          baseline: stats(render.baseline),
          paging: stats(render.paging),
        },
        draftMs: { baseline: stats(keys.baseline), paging: stats(keys.paging) },
        commandMs: {
          baseline: stats(commands.baseline),
          paging: stats(commands.paging),
        },
        fetchMs: {
          memory: stats(fetch.memory),
          disk: stats(fetch.disk),
          crossing: stats(fetch.crossing),
        },
        insertionMs: {
          memory: stats(insert.memory),
          disk: stats(insert.disk),
          crossing: stats(insert.crossing),
        },
      }),
    );
  });
}
