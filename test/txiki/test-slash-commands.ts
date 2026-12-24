import {
  escapeSlash,
  isSlashCommand,
  SlashCommands,
  unescapeSlash,
  type Offers,
} from "../../src/tui/slash-commands.ts";
import { equal, runSuite, test } from "./suite.ts";

const place = { name: "place", type: "string", required: true, rest: true };
const offer = (number: number, name: string, ...commands: object[]) =>
  ({ client: { number, name }, commands }) as unknown as Offers[number];
const route = {
  name: "route",
  description: "Show the way",
  parameters: [place],
};
const mix = {
  name: "mix",
  description: "Mix things",
  parameters: [
    { name: "count", type: "number", required: true },
    { name: "way", type: ["fast", "slow"] },
    { name: "loud", type: "boolean" },
  ],
};

function slash(...offers: Offers) {
  const commands = new SlashCommands();
  commands.offers = offers;
  return commands;
}

test("only one line that begins with a slash is a slash command", () => {
  for (const text of ["/", "/route a b", "//"])
    equal([isSlashCommand(text), unescapeSlash(text)], [true, text]);
  for (const text of ["", "look", "\\/route", "/a\nb", "say /route"])
    equal(isSlashCommand(text), false, text);
  equal(unescapeSlash("\\/route"), "/route");
  equal(unescapeSlash("\\/a\nb"), "\\/a\nb");
  equal(unescapeSlash("\\n"), "\\n");
  for (const text of ["/route", "/a\nb", "look"])
    equal(unescapeSlash(escapeSlash(text)), text);
});

test("arguments are read by what the command takes", () => {
  const commands = slash(offer(7, "mapper", route, mix));
  const read = (text: string) => {
    const action = commands.read(text);
    return action.type === "call"
      ? [action.to, action.command, action.arguments]
      : action.type === "problem"
        ? [action.notice, action.text]
        : action.type === "stop"
          ? ["stop", action.what.kind, action.what.number]
          : action.name;
  };
  equal(read("/route  Market  Square "), [
    7,
    "route",
    { place: "Market  Square" },
  ]);
  equal(read("/route@7 x"), [7, "route", { place: "x" }]);
  equal(read("/route"), ["/route PLACE needs PLACE", "/route "]);
  equal(read("/mix 2"), [7, "mix", { count: 2 }]);
  equal(read("/mix 2 slow true"), [
    7,
    "mix",
    { count: 2, way: "slow", loud: true },
  ]);
  const usage = "/mix COUNT [fast|slow] [LOUD]";
  for (const [line, notice] of [
    ["two", "needs a number for COUNT"],
    ["2 soon", "needs one of these for WAY: fast, slow"],
    ["2 slow yes", "needs true or false for LOUD"],
    ["2 slow true now", 'does not take "now"'],
  ] as const)
    equal(read(`/mix ${line}`), [`${usage} ${notice}`, `/mix ${line}`]);
  for (const text of ["/", "/fly", "/route@8 x", "/Route x", "//"])
    equal(read(text)[0], read("/fly")[0], text);
  equal(read("/quit"), "quit");
  equal(read("/quit now"), ["/quit takes nothing after it", "/quit now"]);
});

test("a name that several clients or this program use needs a number", () => {
  const help = { name: "help", description: "Another" };
  const commands = slash(offer(7, "a", route, help), offer(9, "b", route));
  equal(
    commands.list().map(({ name }) => name),
    [
      "/route@7",
      "/help@7",
      "/route@9",
      "/help",
      "/control",
      "/stop",
      "/reconnect",
      "/quit",
    ],
  );
  equal(commands.read("/route x"), {
    type: "problem",
    notice: "several clients offer that: /route@7, /route@9",
    text: "/route x",
  });
  equal(commands.read("/route@9 x").type, "call");
  equal(commands.read("/help").type, "built-in");
  equal(commands.read("/help@7").type, "call");
});

test("the menu lists names only, and never replaces newer text", async () => {
  const { signal } = new AbortController();
  const commands = slash(offer(7, "mapper", route));
  const names = async (line: string, column = line.length) => {
    const found = await commands.getSuggestions([line], 0, column, { signal });
    return found?.items.map(({ value }) => value) ?? [];
  };
  equal((await names("/")).length, 6);
  equal(await names("/rou"), ["/route"]);
  equal(await names("/rou Market", 4), ["/route"]);
  for (const line of ["", "look", "/route ", "/route x", "/zzz", " /"])
    equal(await names(line), [], line);
  equal(await names("/route", 3), []);
  equal(await commands.getSuggestions(["/", ""], 0, 1, { signal }), null);
  equal(
    await commands.getSuggestions(["/"], 0, 1, { force: true, signal }),
    null,
  );

  const found = await commands.getSuggestions(["/ro"], 0, 3, { signal });
  const [item] = found?.items ?? [];
  if (item === undefined) throw new Error("nothing found");
  equal(
    [item.label, item.description],
    ["/route PLACE", "Show the way · mapper #7"],
  );
  equal(commands.applyCompletion(["/ro"], 0, 3, item, "/ro"), {
    lines: ["/route "],
    cursorLine: 0,
    cursorCol: 7,
  });
  await commands.getSuggestions(["/ro x"], 0, 3, { signal });
  equal(commands.applyCompletion(["/ro x"], 0, 3, item, "/ro").lines, [
    "/route x",
  ]);
  equal(commands.choiceFor("/ro x"), "run");
  equal(commands.choiceFor("/ro xy"), "ignore");
  equal(commands.applyCompletion(["/quit"], 0, 5, item, "/").lines, ["/quit"]);
});

test("arguments are completed by their client or from their choices", async () => {
  const { signal } = new AbortController();
  const asked: unknown[] = [];
  const commands = new SlashCommands((question) => {
    asked.push(question);
    return Promise.resolve([{ value: "Market Square", description: "area" }]);
  });
  const completing = {
    ...route,
    parameters: [{ ...place, completes: true }],
  };
  commands.offers = [offer(7, "mapper", completing, mix)];
  const menu = (line: string, column = line.length) =>
    commands.getSuggestions([line], 0, column, { signal });
  const apply = async (line: string) => {
    const found = await menu(line);
    const [item] = found?.items ?? [];
    if (found === null || item === undefined) return undefined;
    const { lines } = commands.applyCompletion(
      [line],
      0,
      line.length,
      item,
      found.prefix,
    );
    return [lines[0], commands.choiceFor(line)];
  };
  equal(await apply("/route market sq"), ["/route Market Square", "run"]);
  equal(asked, [
    { to: 7, command: "route", parameter: "place", text: "market sq" },
  ]);
  equal(await apply("/route@7 m"), ["/route@7 Market Square", "run"]);
  // A choice in the middle leaves room for what follows.
  equal(await apply("/mix 2 s"), ["/mix 2 slow ", "insert"]);
  for (const line of [
    "/route ",
    "/mix 2",
    "/mix 2 x",
    "/mix 2 slow true x",
    "/fly x",
    "/help x",
  ])
    equal(await menu(line), null, line);
  equal(await menu("/route market", 9), null);
  equal(asked.length, 2);
  equal(
    await commands.getSuggestions(["/route m"], 0, 8, {
      signal: AbortSignal.abort(),
    }),
    null,
  );
  // Two clients offer it, so nobody can be asked.
  commands.offers = [offer(7, "a", completing), offer(9, "b", completing)];
  equal(await menu("/route m"), null);
  equal((await menu("/route@9 m"))?.items.length, 1);
});

test("what is running can be stopped by its title", async () => {
  const commands = slash();
  const read = (text: string) => {
    const action = commands.read(text);
    return action.type === "stop"
      ? action.what.number
      : action.type === "problem"
        ? [action.notice, action.text]
        : action.type;
  };
  equal(read("/stop"), ["nothing is running", ""]);
  const count = { kind: "call", number: 3, title: "/count 9" } as const;
  const route = { kind: "activity", number: 5, title: "Route" } as const;
  commands.running = () => [count];
  equal([read("/stop"), read("/stop COUNT")], [3, 3]);
  equal(read("/stop x"), ["nothing like that is running", "/stop x"]);
  commands.running = () => [count, route];
  equal(read("/stop"), ["say which to stop: /count 9, Route", "/stop "]);
  equal(read("/stop route"), 5);
  // The same title twice needs the number.
  commands.running = () => [route, { ...route, number: 7 }];
  equal(read("/stop route"), [
    "say which to stop: Route #5, Route #7",
    "/stop route",
  ]);
  equal(read("/stop Route #7"), 7);
  const { signal } = new AbortController();
  const line = "/stop #7";
  const menu = await commands.getSuggestions([line], 0, line.length, {
    signal,
  });
  equal(
    menu?.items.map(({ value }) => value),
    ["Route #7"],
  );
  equal(commands.choiceFor(line), "run");
});

await runSuite();
