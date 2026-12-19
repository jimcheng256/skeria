import { FixtureServer } from "./fixture-server.ts";
import { Recorder } from "./recorder.ts";
import { equal, runSuite, test } from "./suite.ts";

/** Open file descriptors in this process, sockets included. */
async function descriptors(): Promise<number> {
  const names: string[] = [];
  for await (const { name } of await tjs.readDir("/dev/fd")) names.push(name);
  return names.length;
}

test("repeated cycles leave no sockets or timers behind", async () => {
  const server = await FixtureServer.listen();
  const recorder = new Recorder();
  const { upstream, clock } = recorder;

  const cycle = async () => {
    // Cancelled while pending.
    let generation = upstream.connect("127.0.0.2", 9);
    await new Promise((resolve) => setTimeout(resolve, 1));
    upstream.close();
    await recorder.state(`${generation} closed cancelled`);

    // Closed by the server with a write outstanding.
    generation = upstream.connect("127.0.0.1", server.port);
    let connection = await server.accept();
    await recorder.state(`${generation} connected`);
    void upstream.write(generation, new Uint8Array([1]));
    await connection.close();
    await recorder.state(`${generation} closed`);

    // Closed by the client.
    generation = upstream.connect("127.0.0.1", server.port);
    connection = await server.accept();
    await recorder.state(`${generation} connected`);
    upstream.close();
    await connection.drain();
    await connection.close();
    await recorder.state(`${generation} closed requested`);
    equal(clock.pending, 0, "timers");
  };

  // The runtime opens some descriptors once, on first use.
  for (let count = 0; count < 5; count++) await cycle();
  const before = await descriptors();
  for (let count = 0; count < 200; count++) await cycle();
  equal(await descriptors(), before, "descriptors");
  equal(upstream.generation, 205 * 3);
  await server.close();
});

await runSuite();
