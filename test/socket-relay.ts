import { once } from "node:events";
import { rename } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";

/**
 * Stands between the TUI and the kernel's socket, so that a test can lose only
 * that link while the session goes on. The kernel's socket moves aside, and the
 * relay listens in its place. Nothing in the kernel changes.
 */
export async function relay(t: TestContext, root: string) {
  const path = join(root, "run", "skeria", "demo.sock");
  const kernelPath = `${path}.kernel`;
  await rename(path, kernelPath);
  let refusals = 0;
  let holdsReplies = false;
  let dropsRequests = false;
  const links = new Set<Socket>();
  const server = createServer((client) => {
    client.on("error", () => undefined);
    if (refusals > 0) {
      refusals--;
      client.destroy();
      return;
    }
    const kernel = createConnection(kernelPath);
    kernel.on("error", () => undefined);
    links.add(client).add(kernel);
    client.on("data", (bytes) => {
      // The kernel never receives these.
      if (!dropsRequests) kernel.write(bytes);
    });
    kernel.on("data", (bytes) => {
      if (!holdsReplies) client.write(bytes);
    });
    for (const [one, other] of [
      [client, kernel],
      [kernel, client],
    ] as const)
      one.on("close", () => {
        other.destroy();
        links.delete(one);
      });
  });
  server.listen(path);
  await once(server, "listening");
  t.after(() => {
    for (const link of links) link.destroy();
    server.close();
  });
  return {
    kernelPath,
    /** The kernel's replies to the TUI stop arriving. */
    holdReplies() {
      holdsReplies = true;
    },
    /** What the TUI sends from now on never reaches the kernel. */
    dropRequests() {
      dropsRequests = true;
    },
    /** Lose every link, and turn the next ones away. */
    drop(refuse = 0) {
      refusals = refuse;
      holdsReplies = false;
      dropsRequests = false;
      for (const link of links) link.destroy();
    },
  };
}
