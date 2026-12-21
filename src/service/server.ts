import { Client, type ServedSession } from "./client.ts";
import { hasCode } from "../runtime/errors.ts";
import type { ByteStreams } from "../transport/upstream.ts";
import type { Clock } from "../clock.ts";
import type { LiveSession } from "../kernel/live-session.ts";
import { encodeMessage } from "./messages.ts";

export const maximumClients = 32;

/** How long clients have to take the last messages when the kernel stops. */
export const farewellMilliseconds = 1_000;

/** A client's connection, whatever carries it. */
export interface ClientConnection extends ByteStreams {
  close(): void;
}

export interface ServiceOptions {
  readonly session: ServedSession & Pick<LiveSession, "status">;
  readonly pid: number;
  readonly clock: Clock;
  readonly log: (line: string) => void;
}

/** Serves every connected client. */
export class Service {
  readonly #options: ServiceOptions;
  readonly #clients = new Map<Client, Promise<void>>();
  #stopping = false;
  #lastClient = 0;

  constructor(options: ServiceOptions) {
    this.#options = options;
  }

  accept(connection: ClientConnection): void {
    const { session, pid, log } = this.#options;
    if (this.#stopping || this.#clients.size >= maximumClients) {
      void refuse(connection);
      return;
    }
    const client = new Client({
      takeNumber: () => ++this.#lastClient,
      streams: connection,
      close: () => {
        connection.close();
      },
      session,
      status: () => {
        // Only the clients that take part, in the order they began.
        const connected = [...this.#clients.keys()]
          .flatMap((client) => {
            const { origin } = client;
            return client.connected && origin !== undefined
              ? [{ ...origin, controlling: client.controlling }]
              : [];
          })
          .sort((a, b) => a.number - b.number);
        return {
          ...session.status(),
          pid,
          clients: connected.length,
          connected,
        };
      },
    });
    const done = client
      .run()
      .catch((error: unknown) => {
        // It left while being written to, which is no failure.
        if (!hasCode(error, "EPIPE", "ECONNRESET"))
          log(`client failed: ${String(error)}`);
      })
      .finally(() => this.#clients.delete(client));
    this.#clients.set(client, done);
  }

  /** Record departures before the session closes its history. */
  endClients(): void {
    this.#stopping = true;
    for (const client of this.#clients.keys()) client.leave();
  }

  /** Send clients what is left and disconnect them all. */
  async stop(): Promise<void> {
    this.endClients();
    const clients = [...this.#clients];
    const farewells = clients.map(([client]) =>
      client.stop().catch(() => undefined),
    );
    const late = Promise.withResolvers<undefined>();
    const cancel = this.#options.clock.schedule(farewellMilliseconds, () => {
      late.resolve(undefined);
    });
    await Promise.race([Promise.all(farewells), late.promise]);
    cancel();
    for (const [client] of clients) client.close();
  }
}

async function refuse(connection: ClientConnection): Promise<void> {
  const writer = connection.writable.getWriter();
  const message = encodeMessage({
    type: "error",
    code: "too-many-clients",
    message: `at most ${maximumClients} clients can connect`,
  });
  // A new connection has room for this, so it cannot wait on the client.
  await writer.write(new TextEncoder().encode(message)).catch(() => undefined);
  connection.close();
}
