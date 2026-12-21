import { DeadlineError, withDeadline } from "../src/runtime/deadline.ts";

/**
 * Runtime behavior that the transport and IPC adapters will rely on. Each check
 * uses loopback or a temporary directory. A failure after a txiki.js upgrade
 * means an assumption recorded in .ai/ no longer holds.
 */

type Detail = Record<string, unknown>;

const patience = 2_000;
const chunk = new Uint8Array(64 * 1024);
/** Far above any socket buffer here, so reaching it means "unbounded". */
const unboundedBytes = 64 * 1024 * 1024;

function assert(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const errorCode = (error: unknown) =>
  (error as { code?: string } | undefined)?.code;

async function failureCode(promise: Promise<unknown>): Promise<unknown> {
  try {
    await withDeadline(promise, patience, "expected failure");
  } catch (error) {
    if (error instanceof DeadlineError) throw error;
    return errorCode(error);
  }
  return "no error";
}

interface Pair {
  client: TCPSocket;
  near: TCPSocketOpenInfo;
  server: TCPSocket;
  far: TCPSocketOpenInfo;
  listener: TCPServerSocket;
}

async function withPair(use: (pair: Pair) => Promise<Detail>): Promise<Detail> {
  const listener = await tjs.listen("tcp", "127.0.0.1", 0);
  const { readable, localPort } = await listener.opened;
  const client = await tjs.connect("tcp", "127.0.0.1", localPort);
  const near = await client.opened;
  const accepted = readable.getReader();
  const server = (await accepted.read()).value;
  assert(server !== undefined, "no accepted connection");
  accepted.releaseLock();
  try {
    const far = await server.opened;
    return await use({ client, near, server, far, listener });
  } finally {
    client.close();
    server.close();
    listener.close();
  }
}

/** Write until one write stays pending, and return that write. */
async function fill(writer: WritableStreamDefaultWriter<Uint8Array>) {
  for (let accepted = 0; accepted < unboundedBytes; accepted += chunk.length) {
    const pending = writer.write(chunk);
    // Claim the rejection now; the caller may look at it much later.
    pending.catch(() => undefined);
    const stuck = await Promise.race([
      pending.then(() => false),
      sleep(300).then(() => true),
    ]);
    if (stuck) return { accepted, pending };
  }
  throw new Error("writes to a peer that never reads are unbounded");
}

const checks: Record<string, () => Promise<Detail>> = {
  "half-close leaves the other direction open": () =>
    withPair(async ({ near, far }) => {
      const writer = near.writable.getWriter();
      await writer.write(new Uint8Array([1, 255, 0]));
      await writer.close();
      const farReader = far.readable.getReader();
      const first = await farReader.read();
      assert(String(first.value) === "1,255,0", "bytes changed");
      assert((await farReader.read()).done, "no end of stream");
      await far.writable.getWriter().write(new Uint8Array([9]));
      const reply = await near.readable.getReader().read();
      assert(String(reply.value) === "9", "no reply after half-close");
      return {};
    }),

  "cancelling a read keeps the write side usable": () =>
    withPair(async ({ near, far }) => {
      const reader = near.readable.getReader();
      const pending = reader.read();
      await withDeadline(reader.cancel(), patience, "cancel");
      assert((await pending).done, "pending read did not finish");
      await near.writable.getWriter().write(new Uint8Array([5]));
      const got = await far.readable.getReader().read();
      assert(String(got.value) === "5", "write after cancel was lost");
      return {};
    }),

  "a refused connection reports ECONNREFUSED": async () => {
    const listener = await tjs.listen("tcp", "127.0.0.1", 0);
    const { localPort } = await listener.opened;
    listener.close();
    await listener.closed;
    const code = await failureCode(
      tjs
        .connect("tcp", "127.0.0.1", localPort)
        .then((socket) => socket.opened),
    );
    assert(code === "ECONNREFUSED", `got ${String(code)}`);
    return {};
  },

  // 127.0.0.2 is not configured on macOS, so a connection there stays pending
  // without leaving the machine.
  "close() cancels a pending connection": async () => {
    const socket = new TCPSocket("127.0.0.2", 9);
    const opened = failureCode(socket.opened);
    const early = await Promise.race([opened, sleep(200).then(() => "still")]);
    assert(early === "still", `connection settled early: ${String(early)}`);
    socket.close();
    const code = await opened;
    assert(code === "ECANCELED", `got ${String(code)}`);
    await withDeadline(socket.closed, patience, "closed");
    return {};
  },

  "a blocked peer bounds writes; only close() releases them": () =>
    withPair(async ({ client, near }) => {
      const writer = near.writable.getWriter();
      let ticks = 0;
      const timer = setInterval(() => ticks++, 10);
      const { accepted, pending } = await fill(writer);
      clearInterval(timer);
      assert(ticks >= 10, "the event loop stalled");
      const abort = writer.abort("stop");
      abort.catch(() => undefined);
      const aborted = await Promise.race([
        abort.then(
          () => true,
          () => true,
        ),
        sleep(500).then(() => false),
      ]);
      assert(!aborted, "abort() now releases a blocked write");
      client.close();
      const code = await failureCode(pending);
      assert(code === "ECANCELED", `pending write got ${String(code)}`);
      await withDeadline(client.closed, patience, "closed");
      return { accepted, ticks };
    }),

  "a closed peer fails a later write with EPIPE": () =>
    withPair(async ({ near, server }) => {
      const writer = near.writable.getWriter();
      server.close();
      await server.closed;
      let code: unknown;
      for (let attempt = 0; attempt < 5 && code !== "EPIPE"; attempt++) {
        code = await failureCode(writer.write(new Uint8Array([1])));
        await sleep(20);
      }
      assert(code === "EPIPE", `got ${String(code)}`);
      return {};
    }),

  "TCP clients that close or reset before they are accepted end nothing":
    async () => {
      // Unix sockets need a guard for this (see src/runtime/local-server.ts).
      // A reset is a close with SO_LINGER at 0.
      const { PosixSocket } = await import("tjs:posix-socket");
      const { AF_INET, SOCK_STREAM, SOL_SOCKET } = PosixSocket.defines;
      const soLinger = 0x80;
      const listener = await tjs.listen("tcp", "127.0.0.1", 0);
      try {
        const { readable, localPort } = await listener.opened;
        for (let index = 0; index < 4; index++) {
          const socket = new PosixSocket(AF_INET, SOCK_STREAM, 6);
          socket.connect(PosixSocket.createSockaddrIn("127.0.0.1", localPort));
          await sleep(20);
          if (index % 2 === 1)
            socket.setopt(
              SOL_SOCKET,
              soLinger,
              new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0]),
            );
          socket.close();
        }
        await sleep(100);
        const reader = readable.getReader();
        const peers: string[] = [];
        for (let index = 0; index < 4; index++) {
          const { value } = await withDeadline(
            reader.read(),
            patience,
            "accept",
          );
          assert(value !== undefined, "no accepted connection");
          const info = await value.opened.catch(() => undefined);
          peers.push(info === undefined ? "failed" : info.remoteAddress);
          value.close();
        }
        reader.releaseLock();
        const second = await failureCode(
          tjs
            .listen("tcp", "127.0.0.1", localPort)
            .then((other) => other.opened),
        );
        assert(
          second === "EADDRINUSE",
          `second listener got ${String(second)}`,
        );
        return { peers };
      } finally {
        listener.close();
      }
    },

  "a Unix socket echoes, rejects a second owner and cleans up": async () => {
    const dir = await tjs.makeTempDir("/tmp/skeria-probe-XXXXXX");
    try {
      const path = `${dir}/endpoint`;
      const listener = await tjs.listen("pipe", path);
      const { readable } = await listener.opened;
      const second = await failureCode(
        tjs.listen("pipe", path).then((other) => other.opened),
      );
      assert(second === "EADDRINUSE", `second owner got ${String(second)}`);
      const client = await tjs.connect("pipe", path);
      const near = await client.opened;
      const server = (await readable.getReader().read()).value;
      assert(server !== undefined, "no accepted connection");
      const { accepted, pending } = await fill(
        (await server.opened).writable.getWriter(),
      );
      const received = await near.readable.getReader().read();
      assert(received.value !== undefined, "nothing received");
      server.close();
      await failureCode(pending);
      client.close();
      listener.close();
      await withDeadline(listener.closed, patience, "listener close");
      const left = await failureCode(tjs.stat(path));
      assert(left === "ENOENT", "closing left the socket file behind");
      return { accepted };
    } finally {
      await tjs.remove(dir);
    }
  },

  "files append, flush and reject exclusive reuse": async () => {
    const dir = await tjs.makeTempDir("/tmp/skeria-probe-XXXXXX");
    try {
      const path = `${dir}/journal`;
      const encoder = new TextEncoder();
      const file = await tjs.open(path, "a", 0o600);
      await file.write(encoder.encode("one\n"));
      const samples: number[] = [];
      for (let count = 0; count < 10; count++) {
        await file.write(encoder.encode("more\n"));
        const started = performance.now();
        await file.datasync();
        samples.push(performance.now() - started);
      }
      await file.close();
      const text = new TextDecoder().decode(await tjs.readFile(path));
      assert(text === "one\n" + "more\n".repeat(10), "content differs");
      assert(((await tjs.stat(path)).mode & 0o777) === 0o600, "wrong mode");
      const reuse = await failureCode(tjs.open(path, "wx"));
      assert(reuse === "EEXIST", `exclusive open got ${String(reuse)}`);
      samples.sort((a, b) => a - b);
      return { datasyncMedianMs: samples[5], datasyncMaxMs: samples.at(-1) };
    } finally {
      await tjs.remove(dir);
    }
  },

  "UTF-8 decodes across reads and replaces invalid bytes": () => {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const text =
      decoder.decode(new Uint8Array([0x43, 0xc3]), { stream: true }) +
      decoder.decode(new Uint8Array([0xa9, 0xff, 0x62, 0xc3]), {
        stream: true,
      }) +
      decoder.decode();
    assert(text === "Cé\ufffdb\ufffd", JSON.stringify(text));
    return Promise.resolve({});
  },

  "the monotonic clock advances with timers": async () => {
    const started = performance.now();
    await sleep(50);
    const elapsed = performance.now() - started;
    assert(elapsed >= 49 && elapsed < 500, `${elapsed} ms`);
    return { elapsed };
  },
};

export async function runChecks(): Promise<number> {
  let failures = 0;
  for (const [name, check] of Object.entries(checks)) {
    try {
      const detail = await withDeadline(check(), 30_000, name);
      console.log(JSON.stringify({ check: name, ok: true, ...detail }));
    } catch (error) {
      failures++;
      const reason = error instanceof Error ? error.message : String(error);
      console.log(JSON.stringify({ check: name, ok: false, reason }));
    }
  }
  console.log(
    JSON.stringify({
      runtime: tjs.version,
      compiled: tjs.args[1] !== "run",
      segmenter: typeof Intl !== "undefined" && "Segmenter" in Intl,
      failures,
    }),
  );
  return failures === 0 ? 0 : 1;
}
