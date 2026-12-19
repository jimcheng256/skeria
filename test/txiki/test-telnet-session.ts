import { dialTcp } from "../../src/runtime/tcp.ts";
import { systemClock } from "../../src/clock.ts";
import { encodeLine } from "../../src/telnet/protocol.ts";
import { Upstream } from "../../src/transport/upstream.ts";
import { dialogue, expectedProtocol, greeting } from "./dialogue.ts";
import { FixtureServer } from "./fixture-server.ts";
import { equal, runSuite, test, within } from "./suite.ts";
import { Transcript } from "./transcript.ts";

test("the synthetic session plays over a real connection", async () => {
  const server = await FixtureServer.listen();
  const transcript = new Transcript();
  const ended = Promise.withResolvers<undefined>();
  let changed = Promise.withResolvers<undefined>();
  let received = 0;
  const upstream = new Upstream({
    dial: dialTcp,
    clock: systemClock,
    observer: {
      state: ({ name }, generation) => {
        if (name === "connected") {
          transcript.protocol.start();
          void upstream.write(generation, new Uint8Array(transcript.replies));
        }
        if (name === "closed") ended.resolve(undefined);
      },
      data: (bytes, generation) => {
        const before = transcript.replies.length;
        transcript.protocol.receive(bytes);
        const replies = transcript.replies.slice(before);
        void upstream.write(generation, new Uint8Array(replies));
        received += bytes.length;
        changed.resolve(undefined);
        changed = Promise.withResolvers<undefined>();
      },
    },
  });
  const generation = upstream.connect("127.0.0.1", server.port);
  const connection = await server.accept();

  equal(
    [...(await connection.receive(greeting.bytes.length))],
    [...greeting.bytes],
  );
  let sent = 0;
  for (const { from, bytes } of dialogue) {
    if (from === "server") {
      await connection.send(bytes);
      sent += bytes.length;
      while (received < sent) await within(changed.promise, "server text");
      continue;
    }
    if (from === "client") {
      const line = new TextDecoder().decode(bytes.slice(0, -2));
      transcript.input(line);
      equal(await upstream.write(generation, encodeLine(line)), "written");
    }
    equal([...(await connection.receive(bytes.length))], [...bytes]);
  }
  await connection.close();
  await within(ended.promise, "the end");
  transcript.protocol.end();
  equal(
    transcript.events.map((event) =>
      event[0] === "gmcp" ? event.slice(0, 3) : event,
    ),
    expectedProtocol,
  );
  equal(transcript.diagnostics, []);
  await server.close();
});

await runSuite();
