import { listenLoopback } from "../../src/runtime/local-server.ts";
import { equal, runSuite, test, within } from "./suite.ts";

const errorCode = (error: unknown) =>
  (error as { code?: string } | undefined)?.code;

test("a loopback server names each client's address and port", async () => {
  const server = await listenLoopback(0);
  try {
    equal(server.address, "127.0.0.1");
    const client = await tjs.connect("tcp", "127.0.0.1", server.port);
    const near = await client.opened;
    const next = await within(server.connections.next(), "accept");
    const connection = next.value;
    if (connection === undefined) throw new Error("no connection");
    equal(connection.peer, { address: "127.0.0.1", port: near.localPort });
    const writer = near.writable.getWriter();
    await writer.write(new Uint8Array([1, 255, 2]));
    const reader = connection.readable.getReader();
    const { value } = await within(reader.read(), "read");
    equal([...(value ?? [])], [1, 255, 2]);
    connection.close();
    client.close();
  } finally {
    await server.close();
  }
});

test("a port in use is refused with EADDRINUSE", async () => {
  const server = await listenLoopback(0);
  try {
    let code: unknown;
    try {
      const other = await listenLoopback(server.port);
      await other.close();
    } catch (error) {
      code = errorCode(error);
    }
    equal(code, "EADDRINUSE");
  } finally {
    await server.close();
  }
});

test("closing the server ends its connections", async () => {
  const server = await listenLoopback(0);
  const ended = server.connections.next();
  await server.close();
  equal((await within(ended, "end")).done, true);
});

await runSuite();
