/*
 * A tiny game to try Skeria with, on this computer only. Any name and password
 * will do. Run it with Node.js:
 *
 *   node examples/practice-game.ts [PORT]
 */
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { pathToFileURL } from "node:url";

const IAC = 255;
const WILL = 251;
const WONT = 252;
const DO = 253;
const SB = 250;
const NOP = 241;
const SE = 240;
const EOR = 239;
const ECHO = 1;
const TERMINAL_TYPE = 24;
const END_OF_RECORD = 25;
const WINDOW_SIZE = 31;
const CHARSET = 42;
const GMCP = 201;

const rooms: Record<string, Record<string, string>> = {
  "Market Square": { north: "North Road", east: "Bakery" },
  "North Road": { north: "City Gate", south: "Market Square" },
  "City Gate": { south: "North Road" },
  Bakery: { west: "Market Square" },
};

/** One player's connection. */
export class Player {
  /** Every line received, in order. The password is among them. */
  readonly lines: string[] = [];
  /** Every Telnet answer received, as [verb, option]. */
  readonly answers: [number, number][] = [];
  /** What the client said about itself, by option. */
  readonly described = new Map<number, string[]>();
  readonly #socket: Socket;
  #stage: "name" | "password" | "playing" = "name";
  #name = "";
  #room = "Market Square";
  #hasGmcp = false;
  #held: number[] = [];

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.on("error", () => undefined);
    socket.on("data", (bytes) => {
      // It is text only after setEncoding().
      if (typeof bytes !== "string") this.#receive(bytes);
    });
    this.#send("Welcome to the practice game.\r\n");
    this.command(WILL, END_OF_RECORD);
    this.command(DO, TERMINAL_TYPE);
    this.command(DO, WINDOW_SIZE);
    this.command(WILL, CHARSET);
    this.#send("Name: ");
  }

  /** Send a Telnet command, such as IAC DO 31. */
  command(...codes: number[]): void {
    this.#socket.write(Uint8Array.from([IAC, ...codes]));
  }

  /** Something happens that the player did not cause. */
  announce(text: string): void {
    if (this.#stage === "playing") this.#send(`${text}\r\n`);
  }

  #send(text: string): void {
    this.#socket.write(text);
  }

  #receive(bytes: Uint8Array): void {
    this.#held.push(...bytes);
    for (;;) {
      const [first, verb, option] = this.#held;
      if (first === IAC) {
        if (verb === NOP) {
          // Skeria sends this to keep the connection open.
          this.#held.splice(0, 2);
          continue;
        }
        if (verb === undefined || option === undefined) return;
        if (verb === SB) {
          // Nothing that the client says here contains a byte 255.
          const end = this.#held.indexOf(SE);
          if (end === -1) return;
          const message = this.#held.splice(0, end + 1);
          this.#describe(option, message.slice(3, -2));
          continue;
        }
        this.answers.push([verb, option]);
        this.#held.splice(0, 3);
        if (verb === WILL && option === TERMINAL_TYPE) this.#message(option, 1);
        if (verb === DO && option === GMCP && !this.#hasGmcp) {
          this.#hasGmcp = true;
          this.command(WILL, GMCP);
        }
        if (verb === DO && option === CHARSET)
          this.#message(option, 1, ...Buffer.from(";UTF-8;US-ASCII"));
        continue;
      }
      const end = this.#held.indexOf(10);
      if (end === -1) return;
      const line = Buffer.from(this.#held.splice(0, end + 1)).toString("utf8");
      this.#line(line.trimEnd());
    }
  }

  /** Send a subnegotiation. */
  #message(option: number, ...payload: number[]): void {
    this.command(SB, option, ...payload, IAC, SE);
  }

  #describe(option: number, payload: number[]): void {
    const known = this.described.get(option) ?? [];
    this.described.set(option, known);
    if (option === WINDOW_SIZE) {
      const [a = 0, b = 0, c = 0, d = 0] = payload;
      known.push(`${a * 256 + b} by ${c * 256 + d}`);
      return;
    }
    if (option === GMCP) {
      known.push(Buffer.from(payload).toString("utf8"));
      return;
    }
    const name = Buffer.from(payload.slice(1)).toString("latin1");
    // A client repeats its last terminal type when there are no more.
    if (option === TERMINAL_TYPE && name !== known.at(-1))
      this.#message(option, 1);
    if (name !== known.at(-1)) known.push(name);
  }

  #line(line: string): void {
    this.lines.push(line);
    switch (this.#stage) {
      case "name":
        this.#name = line;
        this.#stage = "password";
        this.command(WILL, ECHO);
        this.#send("Password: ");
        return;
      case "password":
        this.#stage = "playing";
        this.command(WONT, ECHO);
        this.#send(`\r\nHello, ${this.#name}.\r\n`);
        this.#look();
        break;
      case "playing":
        this.#play(line);
        break;
    }
    this.#send("> ");
    this.command(EOR);
  }

  #play(line: string): void {
    const next = rooms[this.#room]?.[line];
    if (next !== undefined) {
      this.#room = next;
      this.#look();
    } else if (line === "look") this.#look();
    else if (line === "client")
      for (const [what, option] of [
        ["Client", TERMINAL_TYPE],
        ["Window", WINDOW_SIZE],
        ["Character set", CHARSET],
        ["GMCP", GMCP],
      ] as const) {
        const known = this.described.get(option)?.join(", ") ?? "unknown";
        this.#send(`${what}: ${known}\r\n`);
      }
    else if (line === "quit") this.#socket.end("Goodbye.\r\n");
    else this.#send("You cannot do that.\r\n");
  }

  #look(): void {
    const name = this.#room;
    const directions = Object.keys(rooms[name] ?? {});
    const exits = directions.join(", ");
    const info = `Room.Info ${JSON.stringify({ name, exits: directions })}`;
    if (this.#hasGmcp) this.#message(GMCP, ...Buffer.from(info));
    this.#send(`\u001b[1;32m${this.#room}\u001b[0m\r\n[Exits: ${exits}]\r\n`);
  }
}

/** Start a game. Port 0 chooses a free one. */
export async function startGame(port: number) {
  const players: Player[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    players.push(new Player(socket));
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no port");
  return {
    port: address.port,
    players,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const game = await startGame(Number(process.argv[2] ?? 4000));
  console.log(`The practice game is at 127.0.0.1 port ${game.port}.`);
  console.log("Commands: north, south, east, west, look, client, quit.");
  setInterval(() => {
    for (const player of game.players) player.announce("A crow caws.");
  }, 20_000);
}

export const codes = { WONT, DO, TERMINAL_TYPE, WINDOW_SIZE, CHARSET, GMCP };
