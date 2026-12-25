import { Activities } from "./activities.ts";
import { Calls } from "./calls.ts";
import { Completions } from "./completions.ts";
import { Client, type ServedSession } from "./client.ts";
import { hasCode } from "../runtime/errors.ts";
import type { ByteStreams } from "../transport/upstream.ts";
import type { Clock } from "../clock.ts";
import type { LiveSession } from "../kernel/live-session.ts";
import { directedEphemeral, encodeMessage, RequestError } from "./messages.ts";

export const maximumClients = 32;

/** How long clients have to take the last messages when the kernel stops. */
export const farewellMilliseconds = 1_000;

/** A client's connection, whatever carries it. */
export interface ClientConnection extends ByteStreams {
  close(): void;
}

export interface ServiceOptions {
  readonly session: ServedSession &
    Pick<LiveSession, "status" | "onInputHidden">;
  readonly pid: number;
  readonly clock: Clock;
  readonly log: (line: string) => void;
}

/** Serves every connected client. */
export class Service {
  readonly #options: ServiceOptions;
  #pendingBytes = 0;
  readonly #clients = new Map<Client, Promise<void>>();
  readonly #activities: Activities;
  readonly #calls: Calls;
  readonly #completions: Completions;
  #stopping = false;
  #lastClient = 0;
  #lastSuggestion = 0;

  constructor(options: ServiceOptions) {
    this.#options = options;
    this.#activities = new Activities(options.clock, (event) =>
      options.session.recordActivity(event),
    );
    this.#completions = new Completions(options.clock);
    this.#calls = new Calls(options.clock, (event) =>
      options.session.recordCall(event),
    );
    options.session.onInputHidden(() => {
      for (const client of this.#clients.keys()) client.hideDrafts();
    });
  }

  accept(connection: ClientConnection): void {
    const { session, pid, log } = this.#options;
    if (this.#stopping || this.#clients.size >= maximumClients) {
      void refuse(connection);
      return;
    }
    const client = new Client({
      peers: () => this.#clients.keys(),
      nextNumber: () => this.#lastClient + 1,
      reserveBytes: (bytes) => {
        if (
          this.#pendingBytes + bytes >
          directedEphemeral.maximumTotalPendingBytes
        )
          return undefined;
        this.#pendingBytes += bytes;
        return () => {
          this.#pendingBytes -= bytes;
        };
      },
      takeNumber: () => ++this.#lastClient,
      streams: connection,
      close: () => {
        connection.close();
      },
      session,
      drafts: () =>
        [...this.#clients.keys()].flatMap(({ draft }) =>
          draft === undefined ? [] : [draft],
        ),
      publishDraft: (snapshot) => {
        for (const peer of this.#clients.keys()) peer.queueDraft(snapshot);
      },
      forwardSuggestion: ({ id, to, baseRevision, text }, client) => {
        const peer = this.#find(to);
        if (peer === undefined)
          throw new RequestError(
            "unknown-client",
            `no connected client ${to}`,
            id,
          );
        if (peer.inputDrafts !== "edit")
          throw new RequestError(
            "not-an-editor",
            `client ${to} is not subscribed as an editor`,
            id,
          );
        const suggestion = `s${++this.#lastSuggestion}`;
        if (
          !peer.queueSuggestion({
            type: "input-suggestion",
            suggestion,
            client,
            text,
            ...(baseRevision !== undefined && { baseRevision }),
          })
        )
          throw new RequestError(
            "backlog",
            "the editor has too many pending suggestions",
            id,
          );
        return suggestion;
      },
      activities: this.#activities,
      calls: this.#calls,
      completions: this.#completions,
      find: (number) => this.#find(number),
      offers: () =>
        [...this.#clients.keys()]
          .flatMap(({ origin, commands }) =>
            origin === undefined || commands.length === 0
              ? []
              : [{ client: origin, commands }],
          )
          .sort((a, b) => a.client.number - b.client.number),
      offersChanged: () => {
        for (const peer of this.#clients.keys()) peer.offersChanged();
      },
      status: () => {
        // Only the clients that take part, in the order they began.
        const connected = [...this.#clients.keys()]
          .flatMap((client) => {
            const { origin } = client;
            const { inputDrafts, topics, commands } = client;
            return client.connected && origin !== undefined
              ? [
                  {
                    ...origin,
                    controlling: client.controlling,
                    ...(inputDrafts !== undefined && { inputDrafts }),
                    ...(topics !== undefined && { topics }),
                    ...(commands.length > 0 && {
                      commands: commands.map(({ name }) => name),
                    }),
                  },
                ]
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

  #find(number: number): Client | undefined {
    return [...this.#clients.keys()].find(
      (client) => client.connected && client.origin?.number === number,
    );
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
