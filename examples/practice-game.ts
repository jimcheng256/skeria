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
const ECHO = 1;
const END_OF_RECORD = 25;
const EOR = 239;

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
  readonly #socket: Socket;
  #stage: "name" | "password" | "playing" = "name";
  #name = "";
  #room = "Market Square";
  #held: number[] = [];

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.on("error", () => undefined);
    socket.on("data", (bytes) => {
      this.#receive(bytes);
    });
    this.#send("Welcome to the practice game.\r\n");
    this.command(WILL, END_OF_RECORD);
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
        if (verb === undefined || option === undefined) return;
        this.answers.push([verb, option]);
        this.#held.splice(0, 3);
        continue;
      }
      const end = this.#held.indexOf(10);
      if (end === -1) return;
      const line = Buffer.from(this.#held.splice(0, end + 1)).toString("utf8");
      this.#line(line.trimEnd());
    }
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
    else if (line === "quit") this.#socket.end("Goodbye.\r\n");
    else this.#send("You cannot do that.\r\n");
  }

  #look(): void {
    const exits = Object.keys(rooms[this.#room] ?? {}).join(", ");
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
  console.log("Commands: north, south, east, west, look, quit.");
  setInterval(() => {
    for (const player of game.players) player.announce("A crow caws.");
  }, 20_000);
}

export const codes = { WILL, WONT, DO, ECHO, END_OF_RECORD };
