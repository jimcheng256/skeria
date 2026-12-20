import type { KernelClient } from "../../src/cli/kernel-client.ts";
import { Cancelled } from "../../src/runtime/launch.ts";
import {
  reconnect,
  reconnectRetryMilliseconds,
  reconnectWaitMilliseconds,
} from "../../src/tui/reconnect.ts";
import { equal, runSuite, test } from "./suite.ts";

/**
 * Who has the name each time somebody looks: a session ID, or nobody. The ID
 * "refuses" is a kernel that is stopping and turns a client away.
 */
type Holder = string | undefined;

/**
 * A name whose holder changes as the test says. Each start makes what it
 * returns the holder, or fails as the test says.
 */
function name(holders: Holder[], starts: (() => Promise<Holder>)[] = []) {
  const log: string[] = [];
  let holder: Holder = holders.shift();
  const closed: string[] = [];
  const client = (session: string) =>
    ({
      expect: () =>
        session === "refuses"
          ? Promise.reject(new Error("the kernel disconnected"))
          : Promise.resolve({ type: "hello", name: "demo", session }),
      close: () => {
        closed.push(session);
      },
    }) as unknown as KernelClient;
  const controller = new AbortController();
  return {
    log,
    closed,
    controller,
    run: () =>
      reconnect({
        previous: "old",
        signal: controller.signal,
        connect: () => {
          log.push(`look: ${holder ?? "nobody"}`);
          const found = holder === undefined ? undefined : client(holder);
          if (holders.length > 0) holder = holders.shift();
          return Promise.resolve(found);
        },
        start: async (signal) => {
          log.push("start");
          const next = starts.shift();
          if (next === undefined) throw new Error("not expected");
          if (signal.aborted) throw new Cancelled();
          holder = await next();
        },
        sleep: (milliseconds, signal) => {
          log.push(`sleep ${milliseconds}`);
          return signal.aborted
            ? Promise.reject(new Cancelled())
            : Promise.resolve();
        },
      }),
  };
}

const failure = (message: string) => () => Promise.reject(new Error(message));

test("with nobody holding the name, a new session is started", async () => {
  const it = name([undefined], [() => Promise.resolve("new")]);
  const { hello } = await it.run();
  equal(hello.session, "new");
  equal(it.log, ["look: nobody", "start", "look: new"]);
});

test("the session that ended is waited for, until it gives the name up", async () => {
  const it = name(
    ["old", "refuses", undefined],
    [() => Promise.resolve("new")],
  );
  const { hello } = await it.run();
  equal(hello.session, "new");
  equal(it.log, [
    "look: old",
    `sleep ${reconnectRetryMilliseconds}`,
    "look: refuses",
    `sleep ${reconnectRetryMilliseconds}`,
    "look: nobody",
    "start",
    "look: new",
  ]);
  equal(it.closed, ["old", "refuses"]);
});

test("a session that another client started is joined, not started again", async () => {
  const it = name(["other"]);
  const { hello } = await it.run();
  equal([hello.session, it.log], ["other", ["look: other"]]);
  equal(it.closed, []);
});

test("a session that keeps the name fails after the limit, without a start", async () => {
  const it = name(["old"]);
  let error: unknown;
  await it.run().catch((caught: unknown) => (error = caught));
  equal(
    String(error),
    "Error: the session that ended still has the name",
    "the reason",
  );
  const sleeps = it.log.filter((line) => line.startsWith("sleep")).length;
  equal(sleeps, reconnectWaitMilliseconds / reconnectRetryMilliseconds);
  equal(it.log.includes("start"), false);
});

test("a start that fails says why, and is not tried again", async () => {
  const it = name([undefined], [failure("no connection to 127.0.0.1:1")]);
  let error: unknown;
  await it.run().catch((caught: unknown) => (error = caught));
  equal(String(error), "Error: no connection to 127.0.0.1:1");
  equal(it.log, ["look: nobody", "start", "look: nobody"]);
});

test("a start refused because the old kernel is still ending waits for it", async () => {
  const it = name(
    [undefined, "old", undefined],
    [failure('"demo" is already running'), () => Promise.resolve("new")],
  );
  const { hello } = await it.run();
  equal(hello.session, "new");
  equal(it.log, [
    "look: nobody",
    "start",
    "look: old",
    "look: nobody",
    "start",
    "look: new",
  ]);
});

test("a start refused because another client started first joins that one", async () => {
  const it = name([undefined, "other"], [failure('"demo" is already running')]);
  const { hello } = await it.run();
  equal(hello.session, "other");
  equal(it.log, ["look: nobody", "start", "look: other"]);
  equal(it.closed, []);
});

test("cancelling while waiting stops at once, without a start", async () => {
  const it = name(["old"]);
  it.controller.abort();
  let error: unknown;
  await it.run().catch((caught: unknown) => (error = caught));
  equal(error instanceof Cancelled, true);
  equal(it.log, []);
});

test("cancelling during a start is not mistaken for a failure", async () => {
  const it = name(
    [undefined],
    [
      () => {
        it.controller.abort();
        return Promise.reject(new Cancelled());
      },
    ],
  );
  let error: unknown;
  await it.run().catch((caught: unknown) => (error = caught));
  equal(error instanceof Cancelled, true);
  equal(it.log, ["look: nobody", "start"]);
});

test("a new session that is gone at once is a failure", async () => {
  const it = name([undefined], [() => Promise.resolve(undefined)]);
  let error: unknown;
  await it.run().catch((caught: unknown) => (error = caught));
  equal(String(error), "Error: the new session ended at once");
});

await runSuite();
