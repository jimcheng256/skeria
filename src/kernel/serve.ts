import { systemClock } from "../clock.ts";
import { setUmask, startNewSession, tryLockFile } from "../runtime/darwin.ts";
import { hasCode } from "../runtime/errors.ts";
import { nameHeldCode, StartFailed } from "../runtime/launch.ts";
import { systemFiles } from "../runtime/files.ts";
import { listenLocal } from "../runtime/local-server.ts";
import { LogFile } from "../runtime/log-file.ts";
import type { Locations } from "../runtime/locations.ts";
import { dialTcp } from "../runtime/tcp.ts";
import { closeReason } from "../transport/upstream.ts";
import { Service } from "../service/server.ts";
import { newSessionId } from "../session/identity.ts";
import type { WindowPolicy } from "../session/window.ts";
import { defaultDescription } from "../telnet/description.ts";
import { JsonlStore } from "../storage/jsonl.ts";
import { endpointFor } from "./endpoint.ts";
import { LiveSession } from "./live-session.ts";

export interface ServeOptions {
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly window: WindowPolicy;
  readonly locations: Locations;
  /** Leave the terminal, and go on when it closes. */
  readonly detached: boolean;
}

export interface Ready {
  readonly name: string;
  readonly session: string;
  readonly pid: number;
  readonly socket: string;
}

/**
 * Run a kernel until its connection ends, or until SIGTERM, SIGINT, or SIGHUP
 * when not detached. `ready` is called once it is connected to the game. Rejects
 * if it cannot start or connect.
 */
export async function serve(
  options: ServeOptions,
  ready: (ready: Ready) => Promise<void>,
): Promise<void> {
  const { name, host, port, window, locations, detached } = options;
  const endpoint = endpointFor(name, locations);
  if (detached) startNewSession();
  setUmask(0o077);
  await systemFiles.ensureDirectory(locations.runtime);
  await systemFiles.ensureDirectory(locations.logs);

  const lock = tryLockFile(endpoint.lock);
  if (lock === undefined)
    throw new StartFailed(
      `"${name}" is already running, so no new session was started. Join it with "ske play ${name}", or choose another name`,
      nameHeldCode,
    );
  const log = await LogFile.open(endpoint.log);
  // Holding the lock proves that any socket left here has no owner.
  await tjs.remove(endpoint.socket).catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error;
  });

  const stopping = Promise.withResolvers<undefined>();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    tjs.addSignalListener(signal, () => {
      log.write(`received ${signal}`);
      if (signal !== "SIGHUP" || !detached) stopping.resolve(undefined);
    });

  const session = new LiveSession({
    info: {
      id: newSessionId(Date.now()),
      name,
      started: new Date().toISOString(),
    },
    store: new JsonlStore(systemFiles, locations.history),
    dial: dialTcp,
    description: defaultDescription,
    window,
    clock: systemClock,
    now: () => Date.now(),
    log: (line) => {
      log.write(line);
    },
  });
  const service = new Service({
    session,
    pid: tjs.pid,
    clock: systemClock,
    log: (line) => {
      log.write(line);
    },
  });

  const server = await listenLocal(endpoint.socket);
  const accepting = (async () => {
    for await (const connection of server.connections)
      service.accept(connection);
  })().catch((error: unknown) => {
    log.write(`cannot accept clients: ${String(error)}`);
  });

  session.connect(host, port);
  log.write(`ready, session ${session.info.id}`);
  const failure = await Promise.race([session.opened(), stopping.promise]);
  if (session.connection.name === "connected") {
    await ready({
      name,
      session: session.info.id,
      pid: tjs.pid,
      socket: endpoint.socket,
    });
    // A session lasts as long as its connection.
    await Promise.race([stopping.promise, accepting, session.ended()]);
  }
  const isSaved = await session.close(() => {
    service.endClients();
  });
  if (!isSaved) log.write("some history could not be saved");
  await service.stop();
  await server.close();
  log.write("stopped");
  await log.close();
  lock.release();
  if (failure !== undefined)
    throw new Error(
      `no connection to ${host}:${port}: ${closeReason(failure)}`,
    );
}
