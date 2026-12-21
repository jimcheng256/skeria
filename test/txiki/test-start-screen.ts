import "../../src/tui/setup.ts";
import type { KernelClient } from "../../src/cli/kernel-client.ts";
import { checkNewSession, type NewSession } from "../../src/cli/new-session.ts";
import {
  StartScreen,
  type SessionChoice,
  type StartScreenOptions,
} from "../../src/tui/start-screen.ts";
import { equal, runSuite, test } from "./suite.ts";
import { unstyled } from "./tui-stage.ts";

const locations = { config: "/c", history: "/h", logs: "/l", runtime: "/r" };
const quiet = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a new session is checked from the first field on", () => {
  const check = (name: string, host: string, port: string) =>
    checkNewSession({ name, host, port }, locations)?.field;
  equal(check("demo", "localhost", "4000"), undefined);
  equal(check("", "", ""), "name");
  equal(check("../x", "localhost", "4000"), "name");
  equal(check("demo", "", "x"), "host");
  equal(check("demo", "two words", "4000"), "host");
  equal(check("demo", "--force", "4000"), "host");
  for (const port of ["", "0", "65536", "telnet"])
    equal(check("demo", "localhost", port), "port", port);
});

interface Games {
  readonly names?: readonly string[];
  readonly problem?: string;
}

function open(sessions: readonly string[], rows = 30, games?: Games) {
  const started: NewSession[] = [];
  const gamesStarted: string[] = [];
  const opened: string[] = [];
  const signals: AbortSignal[] = [];
  let closed = 0;
  let outcome = () => Promise.resolve();
  const screen = {
    fill: () => undefined,
    draw: () => undefined,
    close: () => {
      closed++;
    },
    closed: new Promise<void>(() => undefined),
    tui: { terminal: { rows } },
  } as unknown as StartScreenOptions["screen"];
  const it = new StartScreen({
    screen,
    sessions: () =>
      Promise.resolve(
        sessions.map((name): SessionChoice => ({
          name,
          description: `${name} here`,
        })),
      ),
    ...(games !== undefined && {
      games: () =>
        games.problem === undefined
          ? Promise.resolve({
              games: (games.names ?? []).map((name) => ({
                name,
                description: `${name} game`,
              })),
            })
          : Promise.reject(new Error(games.problem)),
      startGame: (name: string, signal: AbortSignal) => {
        gamesStarted.push(name);
        signals.push(signal);
        return outcome();
      },
    }),
    check: (session) => checkNewSession(session, locations),
    start: (session, signal) => {
      started.push(session);
      signals.push(signal);
      return outcome();
    },
    connect: (name) => {
      opened.push(name);
      return Promise.resolve({} as unknown as KernelClient);
    },
  });
  it.focused = true;
  it.refresh(true);
  return {
    it,
    started,
    gamesStarted,
    opened,
    signals,
    closed: () => closed,
    type: (...keys: string[]) => {
      // Words are typed letter by letter.
      const all = keys.flatMap((key) =>
        /^\w+$/.test(key) ? Array.from(key) : [key],
      );
      for (const key of all) if (!it.pressed(key)) it.handleInput(key);
    },
    fail: (message: string) => {
      outcome = () => Promise.reject(new Error(message));
    },
    hang: () => {
      outcome = () =>
        new Promise((_resolve, reject) => {
          signals.at(-1)?.addEventListener("abort", () => {
            reject(new Error("cancelled"));
          });
        });
    },
    shows: (text: string) =>
      it.render(80).some((row) => unstyled(row).includes(text)),
  };
}

test("the first session is selected, and enter opens it", async () => {
  const screen = open(["one", "two"]);
  await quiet();
  equal(screen.shows("> one here"), true);
  screen.type("\x1b[B", "\r");
  await quiet();
  equal([screen.opened, screen.started], [["two"], []]);
});

test("without sessions, the form is ready to be filled in", async () => {
  const screen = open([]);
  await quiet();
  equal(screen.shows("none"), true);
  screen.type("demo", "\r", "localhost", "\t", "4000", "\r");
  await quiet();
  equal(screen.started, [{ name: "demo", host: "localhost", port: "4000" }]);
  equal(screen.opened, ["demo"]);
});

test("a mistake leads to its field, and a failure keeps the form", async () => {
  const screen = open(["one"]);
  await quiet();
  // Up from the first row is the last field.
  screen.type("\x1b[A", "40", "\r");
  equal(screen.shows("give it a name"), true);
  screen.fail("no connection");
  screen.type("demo", "\r", "host", "\r", "\r");
  await quiet();
  equal([screen.started.length, screen.opened], [1, []]);
  for (const text of ["no connection", "demo", "host", "40"])
    equal(screen.shows(text), true, text);
  screen.type("0", "\r");
  equal(screen.started.at(-1)?.port, "400");
});

test("typing before the list arrives keeps its place", async () => {
  const screen = open(["one"]);
  screen.type("de");
  await quiet();
  screen.type("mo", "\r", "h", "\r", "1", "\r");
  equal(screen.started, [{ name: "demo", host: "h", port: "1" }]);
});

test("ctrl+c cancels a connection first, and then leaves", async () => {
  const screen = open([]);
  await quiet();
  screen.hang();
  screen.type("d", "\r", "h", "\r", "1", "\r");
  // Nothing else has an effect meanwhile.
  screen.type("x", "\r");
  equal([screen.started.length, screen.shows("connecting to h:1")], [1, true]);
  screen.type("\x03");
  equal([screen.signals[0]?.aborted, screen.closed()], [true, 0]);
  await quiet();
  equal(screen.shows("cancelled"), true);
  screen.type("\x03");
  equal(screen.closed(), 1);
});

test("a long list shows the part around the selected session", async () => {
  const names = Array.from({ length: 40 }, (_, at) => `s${at}`);
  const screen = open(names, 20);
  await quiet();
  equal([screen.shows("s0 here"), screen.shows("s39 here")], [true, false]);
  for (let at = 0; at < 39; at++) screen.type("\x1b[B");
  equal([screen.shows("> s39 here"), screen.shows("s0 here")], [true, false]);
  equal(screen.it.render(80).length <= 20, true);
  for (const width of [1, 10]) screen.it.render(width);
});

test("games come after the sessions, and enter starts one", async () => {
  const screen = open(["one"], 30, { names: ["mud", "other"] });
  await quiet();
  for (const text of ["Running sessions", "> one here", "Games", "mud game"])
    equal(screen.shows(text), true, text);
  screen.type("\x1b[B");
  equal(screen.shows("> mud game"), true);
  screen.type("\r");
  await quiet();
  equal([screen.gamesStarted, screen.opened], [["mud"], ["mud"]]);
});

test("down from the last game goes to the form", async () => {
  const screen = open([], 30, { names: ["mud"] });
  await quiet();
  equal(screen.shows("> mud game"), true);
  screen.type("\x1b[B", "demo", "\r", "h", "\r", "1", "\r");
  await quiet();
  equal(screen.started, [{ name: "demo", host: "h", port: "1" }]);
  equal(screen.gamesStarted, []);
});

test("a game that is running is shown once, as a session", async () => {
  const screen = open(["mud"], 30, { names: ["mud", "other"] });
  await quiet();
  equal(screen.shows("mud game"), false);
  equal(screen.shows("other game"), true);
  screen.type("\x1b[B", "\r");
  await quiet();
  equal(screen.gamesStarted, ["other"]);
});

test("without games, there is no list of them", async () => {
  for (const games of [undefined, { names: [] }]) {
    const screen = open(["one"], 30, games);
    await quiet();
    equal(screen.shows("Games"), false);
  }
});

test("a file that cannot be read is shown, and the form still works", async () => {
  const screen = open([], 30, {
    problem: "config.toml: line 2, column 8: oops",
  });
  await quiet();
  equal(screen.shows("Games"), true);
  equal(screen.shows("config.toml: line 2, column 8: oops"), true);
  // Nothing to select among the games, so the form comes first.
  screen.type("demo", "\r", "h", "\r", "1", "\r");
  await quiet();
  equal(screen.started, [{ name: "demo", host: "h", port: "1" }]);
});

test("ctrl+c cancels a game that is starting", async () => {
  const screen = open([], 30, { names: ["mud"] });
  await quiet();
  screen.hang();
  screen.type("\r");
  equal(screen.shows("starting mud, ctrl+c cancels"), true);
  screen.type("\x03");
  equal([screen.signals[0]?.aborted, screen.closed()], [true, 0]);
  await quiet();
  equal(screen.opened, []);
});

test("many sessions and games share the rows", async () => {
  const sessions = Array.from({ length: 30 }, (_, at) => `s${at}`);
  const games = Array.from({ length: 30 }, (_, at) => `g${at}`);
  const screen = open(sessions, 20, { names: games });
  await quiet();
  equal(screen.it.render(80).length <= 20, true);
  for (const text of ["> s0 here", "g0 game"])
    equal(screen.shows(text), true, text);
  for (let at = 0; at < 59; at++) screen.type("\x1b[B");
  equal(screen.shows("> g29 game"), true);
  equal(screen.it.render(80).length <= 20, true);
});

await runSuite();
