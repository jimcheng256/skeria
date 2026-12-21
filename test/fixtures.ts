/* Helpers that several packaged tests share. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection, type Socket } from "node:net";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

/** The start and serve processes whose arguments mention this folder. */
export function processes(root: string): string[] {
  const all = execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="]);
  return all
    .toString()
    .split("\n")
    .filter((line) => / (start|serve) /.test(line) && line.includes(root));
}

/** A game server of its own, which a test can stop or silence. */
export async function standaloneGame(t: TestContext, port = "0") {
  const code = `const s = require("net").createServer((c) => c.on("error", () => {})).listen({ port: ${port}, host: "127.0.0.1", backlog: 1 }, () => console.log(s.address().port));`;
  const child = spawn(process.execPath, ["-e", code]);
  t.after(() => child.kill("SIGKILL"));
  const [printed] = (await once(child.stdout, "data")) as [Buffer];
  return {
    port: printed.toString().trim(),
    async stop() {
      child.kill("SIGKILL");
      await once(child, "exit");
    },
    /** Neither accept nor refuse another connection. */
    async silence() {
      child.kill("SIGSTOP");
      // The system still accepts a few by itself.
      for (let count = 0; count < 8; count++) {
        const socket = createConnection(Number(this.port), "127.0.0.1");
        socket.on("error", () => undefined);
        t.after(() => socket.destroy());
      }
      await sleep(200);
    },
  };
}

/** What a game sends to ask for the size of the window. */
export const doNaws = Buffer.from([255, 253, 31]);

/** Every size that the game has been told, as "COLSxROWS". */
export function sizesTold(socket: Socket) {
  let bytes = Buffer.alloc(0);
  socket.on("data", (part: Buffer) => {
    bytes = Buffer.concat([bytes, part]);
  });
  const sizes = () => {
    const found: string[] = [];
    for (let at = bytes.indexOf(Buffer.from([255, 250, 31])); at !== -1;) {
      const payload = bytes.subarray(at + 3, at + 7);
      found.push(`${payload.readUInt16BE(0)}x${payload.readUInt16BE(2)}`);
      at = bytes.indexOf(Buffer.from([255, 250, 31]), at + 1);
    }
    return found;
  };
  return {
    sizes,
    async until(wanted: readonly string[]) {
      for (let waited = 0; sizes().length < wanted.length; waited += 10) {
        assert.ok(waited < 5_000, `told ${sizes().join(" ")}`);
        await sleep(10);
      }
      assert.deepEqual(sizes(), wanted);
    },
  };
}
