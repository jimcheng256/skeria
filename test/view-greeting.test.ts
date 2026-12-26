import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

test("both view examples refuse unsupported greetings without writing a probe", async (t) => {
  const dir = await mkdtemp("/tmp/ske-hello-");
  const path = join(dir, "fixture.sock");
  const directedEphemeral = {
    maximumDataBytes: 32768,
    maximumPendingBytes: 131072,
    maximumTotalPendingBytes: 2097152,
  };
  let capabilities: unknown;
  const reads: Promise<number>[] = [];
  const server = createServer((socket) => {
    let bytes = 0;
    socket.on("data", (data: Buffer) => {
      bytes += data.length;
    });
    reads.push(once(socket, "close").then(() => bytes));
    socket.write(
      JSON.stringify({
        v: 1,
        type: "hello",
        session: "fixture",
        name: "demo",
        latest: 0,
        capabilities,
      }) + "\n",
    );
  });
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(path);
  await once(server, "listening");
  for (capabilities of [
    undefined,
    { directedEphemeral },
    {
      ephemeralBroadcast: true,
      directedEphemeral: { ...directedEphemeral, maximumDataBytes: 0 },
    },
  ]) {
    for (const file of ["view-client.ts", "view-publisher.ts"]) {
      await assert.rejects(
        promisify(execFile)(
          process.execPath,
          [join(import.meta.dirname, "../examples", file), path],
          { timeout: 5000 },
        ),
        /requires directed and broadcast ephemeral delivery/,
      );
    }
  }
  assert.deepEqual(await Promise.all(reads), [0, 0, 0, 0, 0, 0]);
});
