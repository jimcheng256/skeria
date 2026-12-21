import type { KernelClient } from "../../src/cli/kernel-client.ts";
import {
  Cancelled,
  nameHeldCode,
  StartFailed,
} from "../../src/runtime/launch.ts";
import {
  findRunning,
  reconnect,
  reconnectRetryMilliseconds,
  reconnectWaitMilliseconds,
} from "../../src/cli/reconnect.ts";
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
/** The kernel that was launched found the name taken. */
const held = () =>
  Promise.reject(new StartFailed('"demo" is already running', nameHeldCode));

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
    [held, () => Promise.resolve("new")],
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
  const it = name([undefined, "other"], [held]);
  const { hello } = await it.run();
  equal(hello.session, "other");
  equal(it.log, ["look: nobody", "start", "look: other"]);
  equal(it.closed, []);
});

test("a kernel that holds the name before it listens is waited for", async () => {
  const it = name([undefined, undefined, undefined, "other"], [held, held]);
  const { hello } = await it.run();
  equal(hello.session, "other");
  equal(it.log, [
    "look: nobody",
    "start",
    "look: nobody",
    "sleep 100",
    "look: nobody",
    "start",
    "look: other",
  ]);
});

test("a name that stays held by nobody who answers fails after the limit", async () => {
  const starts = Array.from({ length: 100 }, () => held);
  const it = name([undefined], starts);
  let error: unknown;
  await it.run().catch((caught: unknown) => (error = caught));
  equal(String(error), 'StartFailed: "demo" is already running');
  const sleeps = it.log.filter((line) => line.startsWith("sleep")).length;
  equal(sleeps, reconnectWaitMilliseconds / reconnectRetryMilliseconds);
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

/** A kernel that answers as told, for findRunning. */
function kernel(session: string, connection: string, isBroken = false) {
  const closed: string[] = [];
  const client = {
    expect: (type: string) =>
      isBroken
        ? Promise.reject(new Error("the kernel disconnected"))
        : Promise.resolve(
            type === "hello"
              ? { type, session, name: "demo", latest: 7 }
              : { type, status: { session, connection: { name: connection } } },
          ),
    request: () => Promise.resolve(),
    close: () => {
      closed.push(session);
    },
  } as unknown as KernelClient;
  return { closed, connect: () => Promise.resolve(client) };
}

test("a session that is still connected is found to rejoin", async () => {
  const it = kernel("old", "connected");
  const found = await findRunning(it.connect, "old");
  equal([found?.hello.latest, found?.status.connection.name], [7, "connected"]);
  equal(it.closed, []);
});

test("nothing is found to rejoin unless it is the same session, still connected", async () => {
  equal(await findRunning(() => Promise.resolve(undefined), "old"), undefined);
  const refuses = () => Promise.reject(new Error("EINVAL"));
  equal(await findRunning(refuses, "old"), undefined, "a socket that refuses");
  for (const [it, what] of [
    [kernel("other", "connected"), "another session"],
    [kernel("old", "closed"), "the session has ended"],
    [kernel("old", "connected", true), "it goes away while asked"],
  ] as const) {
    equal(await findRunning(it.connect, "old"), undefined, what);
    equal(it.closed.length, 1, `${what}: closed`);
  }
});

await runSuite();
