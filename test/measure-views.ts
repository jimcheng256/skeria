// npm run build && node test/measure-views.ts
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { world } from "./world.ts";
import { grid, sizes } from "./grid-sizes.ts";

async function run(
  readers: number,
  stall: boolean,
  text: string,
  mode: "recorded" | "directed" | "broadcast" | "individual" = "recorded",
) {
  const ephemeral = mode !== "recorded";
  const cleanup: (() => unknown)[] = [];
  try {
    const scope = {
      after: (fn: () => unknown) => {
        cleanup.push(fn);
      },
    } as Parameters<typeof world>[0];
    const { root, start, connection } = await world(scope);
    const { pid } = await start();
    (await connection()).resume();
    async function peer() {
      const socket = createConnection(join(root, "run/skeria/demo.sock"));
      cleanup.push(() => socket.destroy());
      socket.setTimeout(15000, () => socket.destroy());
      const lines = createInterface({ input: socket });
      const iterator = lines[Symbol.asyncIterator]();
      async function next(type: string) {
        const line = await iterator.next();
        assert.ok(!line.done);
        const msg = JSON.parse(line.value) as {
          type: string;
          skipped?: number;
          grant: number;
          client: number;
        };
        assert.equal(msg.type, type, line.value);
        return msg;
      }
      await next("hello");
      return {
        socket,
        lines,
        next,
        send: (fields: object) =>
          socket.write(JSON.stringify({ v: 1, id: "a", ...fields }) + "\n"),
      };
    }
    const sender = await peer(),
      controller = await peer();
    const counts: number[] = [];
    const targets: number[] = [];
    let skipped = 0;
    for (let i = 0; i < readers + Number(stall); i++) {
      const p = await peer();
      if ((mode === "directed" && i === 0) || mode === "individual") {
        p.send({ op: "identify", name: "recipient" });
        targets.push((await p.next("identified")).client);
      }
      p.send({
        op: "subscribe",
        kinds: ["message"],
        ...(ephemeral && { ephemeral: true }),
      });
      await p.next("subscribed");
      await p.next("live");
      if (i === readers) {
        p.socket.pause();
        continue;
      }
      counts.push(0);
      p.lines.on("line", (line: string) => {
        if (
          (JSON.parse(line) as { type: string }).type ===
          (ephemeral ? "ephemeral" : "event")
        )
          counts[i] = (counts[i] ?? 0) + 1;
      });
    }
    const rss = async () =>
      Number(
        (
          await promisify(execFile)("/bin/ps", [
            "-o",
            "rss=",
            "-p",
            String(pid),
          ])
        ).stdout.trim(),
      ) / 1024;
    const initial = await rss();
    let peak = initial;
    const sampling = new AbortController();
    const sample = (async () => {
      while (!sampling.signal.aborted) {
        peak = Math.max(peak, await rss());
        await sleep(10);
      }
    })();
    const latency: number[] = [];
    let sent = 0,
      lag = 0,
      queued = 0;
    const data = ephemeral ? (JSON.parse(text) as object) : undefined;
    const begin = performance.now();
    try {
      for (let batch = 0; batch < 100; batch++) {
        for (let i = 0; i < 8; i++) {
          if (targets.length) {
            for (const to of targets)
              sender.send({
                op: "message",
                topic: "view.grid",
                to,
                ephemeral: true,
                data,
              });
          } else
            sender.send({
              op: "message",
              topic: "view.grid",
              to: "broadcast",
              ...(ephemeral ? { ephemeral: true, data } : { text }),
            });
          sent++;
        }
        queued = Math.max(queued, sender.socket.writableLength);
        for (const count of counts) lag = Math.max(lag, sent - count);
        const before = performance.now();
        controller.send({ op: "acquire" });
        const { grant } = await controller.next("acquired");
        latency.push(performance.now() - before);
        controller.send({ op: "release", grant });
        await controller.next("released");
        for (let i = 0; i < 8 * Math.max(1, targets.length); i++)
          skipped +=
            (await sender.next(ephemeral ? "queued" : "posted")).skipped ?? 0;
      }
      const deadline = performance.now() + 5000;
      while (counts.some((n) => n < sent)) {
        assert.ok(performance.now() < deadline);
        await sleep(5);
      }
      const rate = Math.round((sent * 1000) / (performance.now() - begin));
      latency.sort((a, b) => a - b);
      console.log({
        mode,
        skipped,
        bytes: Buffer.byteLength(text),
        readers,
        stall,
        rate,
        p50: latency[49],
        p99: latency[98],
        initial,
        peak,
        queued,
        lag,
      });
    } finally {
      sampling.abort();
      await sample;
    }
  } finally {
    for (const fn of cleanup.reverse()) await fn();
  }
}
if (process.argv.includes("--broadcast")) {
  const text = JSON.stringify(grid(50, true, true));
  for (let n = 0; n < 5; n++) {
    for (const readers of [0, 1, 3])
      for (const stall of [false, true]) {
        await run(readers, stall, text);
        await run(readers, stall, text, "broadcast");
      }
    await run(3, false, text, "individual");
  }
} else if (process.argv.includes("--directed")) {
  const text = JSON.stringify(grid(50, true, true));
  for (let n = 0; n < 5; n++)
    for (const stall of [false, true]) {
      await run(1, stall, text);
      await run(1, stall, text, "directed");
    }
} else {
  for (const size of [40, 50, 128])
    for (const dense of [false, true])
      for (const compact of [false, true])
        console.log(size, dense, compact, ...sizes(grid(size, dense, compact)));
  for (const text of ["x".repeat(90), JSON.stringify(grid(50, true, true))])
    for (const readers of [0, 1, 3])
      for (const stall of [false, true]) await run(readers, stall, text);
}
