import {
  builtInWindow,
  ConfigError,
  emptyConfig,
  loadConfig,
  parseSize,
  readConfig,
  type Config,
} from "../../src/config/games.ts";
import { parseToml, TomlSyntaxError } from "../../src/config/toml.ts";
import type { Locations } from "../../src/runtime/locations.ts";
import { equal, runSuite, test } from "./suite.ts";

const demo = `
[games.demo]
host = "localhost"
port = 4000
`;

/** The games, as plain values that compare easily. */
const games = (config: Config) => Object.fromEntries(config.games);

/** The message of what this throws, or "nothing". */
function problem(run: () => unknown): string {
  try {
    run();
    return "nothing";
  } catch (error) {
    return error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error);
  }
}

const reading = (text: string) => problem(() => readConfig(text));

test("a game needs only a host and a port", () => {
  equal(games(readConfig(demo)), {
    demo: {
      name: "demo",
      host: "localhost",
      port: 4000,
      window: builtInWindow,
    },
  });
  equal(readConfig(demo).window, builtInWindow);
});

test("an empty file has no games, and the built-in window", () => {
  for (const text of ["", "# nothing yet\n", "[defaults]\n", "[games]\n"])
    equal(readConfig(text), { window: builtInWindow, games: new Map() }, text);
});

test("a game's window overrides [defaults], which overrides the built-in one", () => {
  const config = readConfig(`
[defaults]
window = "120x40"

[games.plain]
host = "a.example"
port = 23

[games.fixed]
host = "b.example"
port = 23
window = "80x24"

[games.follows]
host = "c.example"
port = 23
window = "follow"
`);
  equal(config.window, { follow: false, columns: 120, rows: 40 });
  equal(
    [...config.games.values()].map(({ name, window }) => [name, window]),
    [
      ["plain", { follow: false, columns: 120, rows: 40 }],
      ["fixed", { follow: false, columns: 80, rows: 24 }],
      // The preset comes from [defaults].
      ["follows", { follow: true, columns: 120, rows: 40 }],
    ],
  );
});

test("following by default takes the built-in preset, and a game's size is fixed", () => {
  const config = readConfig(`
[defaults]
window = "follow"

[games.inherits]
host = "a.example"
port = 23

[games.fixed]
host = "b.example"
port = 23
window = "90x30"
`);
  const following = { ...builtInWindow, follow: true };
  equal(config.window, following);
  equal(config.games.get("inherits")?.window, following);
  equal(config.games.get("fixed")?.window, {
    follow: false,
    columns: 90,
    rows: 30,
  });
});

test("sizes are columns by rows, each from 1 to 65535", () => {
  equal(parseSize("1x1"), { columns: 1, rows: 1 });
  equal(parseSize("65535x65535"), { columns: 65_535, rows: 65_535 });
  for (const text of [
    "0x24",
    "100x0",
    "65536x24",
    "100x65536",
    "100X24",
    "100 x 24",
    " 100x24",
    "100x",
    "x24",
    "100",
    "-1x24",
    "1.5x24",
    "000001x24",
    "",
  ])
    equal(parseSize(text), undefined, text);
});

test("a name with a dot is quoted, and follows the rule for a session's name", () => {
  const config = readConfig(`
[games."my.game"]
host = "localhost"
port = 4000
`);
  equal([...config.games.keys()], ["my.game"]);
  equal(
    reading(`[games."bad name"]\nhost = "h"\nport = 1\n`),
    'ConfigError: games."bad name" cannot be the name of a game. Use up to 32 letters, digits, dots, dashes and underscores, starting with a letter or digit',
  );
  equal(
    reading(`[games.${"a".repeat(33)}]\nhost = "h"\nport = 1\n`).includes(
      "cannot be the name of a game",
    ),
    true,
  );
  equal(
    reading(`[games._hidden]\nhost = "h"\nport = 1\n`).includes(
      "cannot be the name",
    ),
    true,
  );
});

test("each problem says which game and which key", () => {
  const cases: [string, string][] = [
    [`[games.demo]\nport = 4000\n`, "games.demo needs a host"],
    [`[games.demo]\nhost = "h"\n`, "games.demo needs a port"],
    [
      `[games.demo]\nhost = 4\nport = 4000\n`,
      "games.demo.host must be a host name or an address",
    ],
    [
      `[games.demo]\nhost = ""\nport = 4000\n`,
      "games.demo.host must be a host name or an address",
    ],
    [
      `[games.demo]\nhost = " h"\nport = 4000\n`,
      "games.demo.host must be a host name or an address",
    ],
    [
      `[games.demo]\nhost = "h"\nport = "4000"\n`,
      "games.demo.port must be a number from 1 to 65535",
    ],
    [
      `[games.demo]\nhost = "h"\nport = 0\n`,
      "games.demo.port must be a number from 1 to 65535",
    ],
    [
      `[games.demo]\nhost = "h"\nport = 65536\n`,
      "games.demo.port must be a number from 1 to 65535",
    ],
    [
      `[games.demo]\nhost = "h"\nport = 23.5\n`,
      "games.demo.port must be a number from 1 to 65535",
    ],
    [
      `[games.demo]\nhost = "h"\nport = 23\nwindow = "wide"\n`,
      'games.demo.window must be "follow" or a size such as "100x24", columns by rows, each from 1 to 65535',
    ],
    [
      `[games.demo]\nhost = "h"\nport = 23\nwindow = 100\n`,
      'games.demo.window must be "follow" or a size such as "100x24", columns by rows, each from 1 to 65535',
    ],
    [
      `[defaults]\nwindow = "0x0"\n`,
      'defaults.window must be "follow" or a size such as "100x24", columns by rows, each from 1 to 65535',
    ],
    [`games = 3\n`, "games must be a table"],
    [`defaults = []\n`, "defaults must be a table"],
    [`[games]\ndemo = "localhost:4000"\n`, "games.demo must be a table"],
  ];
  for (const [text, message] of cases)
    equal(reading(text), `ConfigError: ${message}`, text);
});

test("unknown keys and tables are errors, so a typo is not ignored", () => {
  equal(
    reading(`[games.demo]\nhost = "h"\nport = 1\nprot = 2\n`),
    "ConfigError: games.demo.prot is not a setting Skeria knows",
  );
  equal(
    reading(`[defaults]\ncolumns = 80\n`),
    "ConfigError: defaults.columns is not a setting Skeria knows",
  );
  equal(
    reading(`[game.demo]\nhost = "h"\nport = 1\n`),
    "ConfigError: game is not a setting Skeria knows",
  );
  equal(
    reading(`name = "x"\n`),
    "ConfigError: name is not a setting Skeria knows",
  );
});

test("a date is not a string, though TOML has them", () => {
  equal(
    reading(`[games.demo]\nhost = 1979-05-27\nport = 1\n`),
    "ConfigError: games.demo.host must be a host name or an address",
  );
  equal(
    reading(`[games]\ndemo = 1979-05-27T07:32:00Z\n`),
    "ConfigError: games.demo must be a table",
  );
});

test("a syntax error gives its line and column", () => {
  const thrown = problem(() => parseToml(`[games.demo]\nhost = "h\n`));
  equal(thrown.startsWith("TomlSyntaxError: "), true, thrown);
  try {
    parseToml(`a = 1\nb = = 2\n`);
  } catch (error) {
    equal(error instanceof TomlSyntaxError, true);
    if (error instanceof TomlSyntaxError) {
      equal(error.line, 2);
      equal(error.message.includes("\n"), false, "one line");
    }
  }
  equal(
    reading(`a = 1\nb = = 2\n`).startsWith("ConfigError: line 2, column "),
    true,
  );
  // A key given twice is an error in TOML.
  equal(
    reading(`[games.demo]\nhost = "a"\nhost = "b"\nport = 1\n`).startsWith(
      "ConfigError: line 3",
    ),
    true,
  );
});

test("keys that could change an object's prototype are refused", () => {
  equal(
    reading(`[games.__proto__]\nhost = "h"\nport = 1\n`).startsWith(
      "ConfigError: line 1",
    ),
    true,
  );
});

const locations: Locations = {
  history: "/h",
  logs: "/l",
  runtime: "/r",
  config: "/home/me/.config/skeria",
};

/** Files that hold one configuration file, or fail as told. */
function files(content: Uint8Array | Error) {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await
    async *read(path: string) {
      equal(path, "/home/me/.config/skeria/config.toml");
      if (content instanceof Error) throw content;
      // In pieces that are reused, as a file's are.
      const buffer = new Uint8Array(3);
      for (let at = 0; at < content.length; at += 3) {
        const piece = content.subarray(at, at + 3);
        buffer.set(piece);
        yield buffer.subarray(0, piece.length);
      }
    },
  };
}

const failure = (code: string) =>
  Object.assign(new Error(`${code}: it failed`), { code });

async function loading(content: Uint8Array | Error): Promise<string> {
  try {
    await loadConfig(locations, files(content));
    return "nothing";
  } catch (error) {
    return error instanceof ConfigError
      ? error.message
      : `not a ConfigError: ${String(error)}`;
  }
}

test("a file read in pieces is put together", async () => {
  const config = await loadConfig(
    locations,
    files(new TextEncoder().encode(`${demo}# é and 市場\n`)),
  );
  equal(config.games.get("demo")?.port, 4000);
});

test("without a file, there are no games", async () => {
  equal(await loadConfig(locations, files(failure("ENOENT"))), emptyConfig);
});

test("problems with the file say where it is", async () => {
  const path = "/home/me/.config/skeria/config.toml";
  equal(
    await loading(failure("EACCES")),
    `${path} cannot be read: EACCES: it failed`,
  );
  equal(
    await loading(new Uint8Array([0x61, 0x20, 0x3d, 0x20, 0xc3, 0x28])),
    `${path} is not UTF-8 text`,
  );
  equal(
    await loading(new Uint8Array(1024 * 1024 + 1).fill(0x23)),
    `${path} is larger than 1 MB`,
  );
  equal(
    await loading(new TextEncoder().encode(`[games.demo]\nport = 1\n`)),
    `${path}: games.demo needs a host`,
  );
  equal(
    (await loading(new TextEncoder().encode(`x = = 1\n`))).startsWith(
      `${path}: line 1, column `,
    ),
    true,
  );
});

test("a file of exactly 1 MB is allowed", async () => {
  const bytes = new Uint8Array(1024 * 1024).fill(0x23);
  equal(await loading(bytes), "nothing");
});

await runSuite();
