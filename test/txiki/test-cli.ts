import { parseArguments } from "../../src/cli/arguments.ts";
import { Renderer } from "../../src/cli/render.ts";
import { endpointFor } from "../../src/kernel/endpoint.ts";
import { chooseSessions, type PruneRule } from "../../src/cli/prune.ts";
import { matchingIds, shortId } from "../../src/cli/session-ids.ts";
import { describeSize } from "../../src/cli/size.ts";
import { Typing } from "../../src/cli/typing.ts";
import type { Message } from "../../src/service/messages.ts";
import type { EventBody } from "../../src/session/event.ts";
import type { StyledText } from "../../src/session/styled-text.ts";
import { equal, runSuite, test } from "./suite.ts";

function failure(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  return "no error";
}

const parse = (text: string) => parseArguments(text.split(" "), "/here");

test("options may come anywhere and in either form", () => {
  equal(parse("tail --after 5 demo --json"), {
    words: ["tail", "demo"],
    options: { after: 5, json: true },
  });
  equal(parse("--last=0 tail").options, { last: 0 });
  equal(parse("list --history old").options, { history: "/here/old" });
  equal(parse("list --history=/old").options, { history: "/old" });
});

test("text after -- is never an option", () => {
  equal(parse("send --take demo -- --json"), {
    words: ["send", "demo", "--json"],
    options: { take: true },
  });
});

test("mistakes are explained", () => {
  const mistakes = {
    "--color": "unknown option --color",
    "--constructor": "unknown option --constructor",
    "--json=1": "--json takes no value",
    "--after": "--after needs a value",
    "--after=": "--after needs a value",
    "--after -1": '--after must be a whole number, not "-1"',
    "--last 1.5": '--last must be a whole number, not "1.5"',
  };
  for (const [text, wanted] of Object.entries(mistakes))
    equal(
      failure(() => parse(text)),
      wanted,
    );
});

test("sizes are rounded to a number that is easy to read", () => {
  const sizes = {
    0: "0 B",
    999: "999 B",
    1_000: "1.0 KB",
    9_949: "9.9 KB",
    9_950: "10 KB",
    999_499: "999 KB",
    999_500: "1.0 MB",
    1_240_000_000: "1.2 GB",
    5_000_000_000_000_000: "5000 TB",
  };
  for (const [bytes, wanted] of Object.entries(sizes))
    equal(describeSize(Number(bytes)), wanted);
});

test("the end of a session says what could not be saved", () => {
  const render = (unsaved?: number) =>
    new Renderer({ unfinished: false, color: false }).render({
      type: "bye",
      ...(unsaved !== undefined && { unsaved }),
    });
  equal(render(), "-- the session has ended\n");
  const wanted = (events: string) =>
    `-- the session has ended, but its last ${events} could not be saved\n`;
  equal(render(1), wanted("event"));
  equal(render(2), wanted("2 events"));
});

test("ages and sizes need a unit", () => {
  const ages = { "12h": 43_200_000, "90d": 7_776_000_000, "1.5W": 907_200_000 };
  for (const [text, wanted] of Object.entries({ ...ages, "0d": 0 }))
    equal(parse(`prune --older-than ${text}`).options, {
      "older-than": wanted,
    });
  const sizes = { "1G": 1e9, "1.5gb": 1.5e9, "500M": 5e8, "2K": 2e3, "0M": 0 };
  for (const [text, wanted] of Object.entries(sizes))
    equal(parse(`prune --keep=${text}`).options, { keep: wanted });
  for (const text of ["90", "d", "-1d", "1y", "1 d", ".5d", "1dd", "1e9d"])
    equal(
      failure(() => parseArguments(["--older-than", text], "/")),
      `--older-than must be a number of hours, days or weeks, such as 12h, 90d or 8w, not "${text}"`,
    );
  for (const text of ["10", "B", "10B", "1d", "-1G", "1GBB", "99999999T"])
    equal(
      failure(() => parse(`--keep ${text}`)),
      `--keep must be a size with its unit, such as 500M or 1.5G, not "${text}"`,
    );
});

/** Sessions of 10 bytes each, started on 1 to 5 January. C is in use. */
const saved = ["a", "b", "c", "d", "e"].map((id, index) => ({
  id,
  started: `2026-01-0${index + 1}T00:00:00.000Z`,
  bytes: 10,
  inUse: id === "c",
}));
const day = 24 * 60 * 60 * 1000;

function chosen(rule: PruneRule, sessions = saved) {
  const now = Date.parse("2026-01-06T00:00:00.000Z");
  const found = chooseSessions(sessions, rule, now);
  return `${found.chosen.map(({ id }) => id).join("")} ${found.remaining}`;
}

test("sessions are chosen by age, up to the exact limit", () => {
  equal(chosen({ olderThan: 5 * day }), " 50", "exactly that old");
  equal(chosen({ olderThan: 5 * day - 1 }), "a 40");
  equal(chosen({ olderThan: 1 }), "abde 10", "never one in use");
  const unknown = saved.map((it) => ({ ...it, started: "long ago" }));
  equal(chosen({ olderThan: 0 }, unknown), " 50");
  const missing = saved.map(({ id, bytes, inUse }) => ({ id, bytes, inUse }));
  equal(chooseSessions(missing, { olderThan: 0 }, Date.now()).chosen, []);
});

test("sessions are chosen by size, oldest first", () => {
  equal(chosen({ keep: 50 }), " 50", "exactly enough room");
  equal(chosen({ keep: 49 }), "a 40");
  equal(chosen({ keep: 40 }), "a 40");
  equal(chosen({ keep: 39 }), "ab 30");
  equal(chosen({ keep: 29 }), "abd 20", "past the one in use");
  equal(chosen({ keep: 5 }), "abde 10", "the one in use is too large");
  equal(chosen({ keep: 0 }, []), " 0");
  equal(chosen({}), " 50", "no rule chooses nothing");
});

test("with both rules, size counts what age has left", () => {
  equal(chosen({ olderThan: 4 * day, keep: 40 }), "a 40");
  equal(chosen({ olderThan: 4 * day, keep: 30 }), "ab 30");
  equal(chosen({ olderThan: 2 * day, keep: 50 }), "ab 30");
});

test("a session is found by the end of its ID", () => {
  const ids = [
    "01a28f70-ba77-7243-9756-9e5906209225",
    "01a28f70-ba77-7243-9756-9e5a06209225",
    "01a28f70-ba77-7243-9756-9e5906209226",
  ] as const;
  const [first, second, third] = ids;
  equal(shortId(first), "06209225");
  equal(matchingIds("06209226", ids), [third]);
  equal(matchingIds("06209225", ids), [first, second]);
  equal(matchingIds("906209225", ids), [first], "a longer ending");
  equal(matchingIds("9756-9E5A06209225", ids), [second], "any case");
  equal(matchingIds(second, ids), [second], "the whole ID");
  // Too short, the beginning, the middle, or longer than an ID.
  for (const text of ["", "6209226", "01a28f70", "9e590620", `0${first}`])
    equal(matchingIds(text, ids), [], text);
});

test("names that could reach other files or be too long are refused", () => {
  const locations = { history: "", config: "", logs: "/l", runtime: "/r" };
  equal(endpointFor("a-B.1", locations), {
    socket: "/r/a-B.1.sock",
    lock: "/r/a-B.1.lock",
    log: "/l/a-B.1.log",
  });
  for (const name of ["", ".a", "a/b", "a b", "é", "x".repeat(33)])
    equal(
      failure(() => endpointFor(name, locations)).includes("cannot be a name"),
      true,
      name,
    );
  const at = (length: number) =>
    failure(() =>
      endpointFor("a", {
        ...locations,
        runtime: `/${"r".repeat(length - 1 - "/a.sock".length)}`,
      }),
    );
  equal(at(103), "no error");
  equal(at(104).startsWith("the socket path is 104 bytes"), true);
});

const header = { v: 1, session: "s", seq: 1, time: "", generation: 1 } as const;
const event = (body: EventBody): Message => ({
  type: "event",
  replay: false,
  event: { ...header, ...body },
});
const line = (content: StyledText) =>
  event({ kind: "line", ending: "newline", ...content });
const tail = (text: string): Message => ({
  type: "tail",
  tail: { session: "s", generation: 1, revision: 1, time: "", text },
});

function render(unfinished: boolean, color: boolean, ...messages: Message[]) {
  const renderer = new Renderer({ unfinished, color });
  return messages.map((message) => renderer.render(message));
}

test("an unfinished line grows in place", () => {
  const messages = [tail("Na"), tail("Name: "), line({ text: "Name: ok" })];
  equal(render(true, false, ...messages), ["Na", "me: ", "ok\n"]);
  equal(render(false, false, ...messages), ["", "", "Name: ok\n"]);
  const input = event({ kind: "input", text: "me" });
  equal(render(true, false, tail("Name: "), input, tail("Name: H")), [
    "Name: ",
    "\n> me\n",
    "Name: H",
  ]);
});

test("a new line is not taken for more of the last one", () => {
  equal(render(true, false, line({ text: "ab" }), tail("abc")), [
    "ab\n",
    "abc",
  ]);
});

test("pressing Enter is not taken for output", () => {
  const renderer = new Renderer({ unfinished: true, color: false });
  const show = (message: Message) => renderer.render(message);
  equal(show(tail("Name: ")), "Name: ");
  renderer.entered();
  equal(show(tail("Name: Hello")), "Hello");
  equal(show(line({ text: "Name: Hello" })), "\n");
  equal(show(tail("> ")), "> ");
  renderer.entered();
  equal(show(line({ text: "> " })), "", "Enter already ended the line");
  equal(show(line({ text: "" })), "\n", "a blank line stays");
  equal(show(tail("> ")), "> ");
  renderer.entered();
  equal(renderer.notice("-- note"), "-- note\n");
});

test("typed lines are whole, and can be edited while hidden", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const typing = new Typing();
  equal(typing.push(bytes("nor")).lines, []);
  equal(typing.push(bytes("th\r\n\nlo")).lines, ["north", ""]);
  equal(typing.push(bytes("ok\n")).lines, ["look"]);
  const [first = 0, ...rest] = bytes("é\n");
  equal(typing.push(new Uint8Array([first])).lines, []);
  equal(typing.push(new Uint8Array(rest)).lines, ["é"]);
  typing.push(bytes("end"));
  equal([typing.end(), typing.end()], ["end", undefined]);

  typing.isRaw = true;
  equal(typing.push(bytes("se😀\u007fcret\r")), {
    lines: ["secret"],
    left: false,
  });
  equal(typing.push(bytes("x\u0004")).left, false);
  equal(typing.push(bytes("\u007f\u0004")).left, true);
  equal(typing.push(bytes("\u0003")).left, true);
});

test("styles are shown only in color, and controls never", () => {
  const styled = line({
    text: "a\u0007b\tc\u009bd",
    spans: [
      { start: 1, end: 3, style: { bold: true, foreground: 208 } },
      {
        start: 5,
        end: 7,
        style: { underline: "curly", background: "#ff8700" },
      },
    ],
    controls: [{ at: 0, sequence: "\u001b]0;t\u0007", meaning: "unknown" }],
  });
  equal(render(true, false, styled), ["ab\tcd\n"]);
  equal(render(true, true, styled), [
    "a\u001b[0;1;38;5;208mb\u001b[0m\tc\u001b[0;4:3;48;2;255;135;0md\u001b[0m\n",
  ]);
});

test("a style continues where the shown part ended", () => {
  const spans = [{ start: 0, end: 4, style: { italic: true } }] as const;
  equal(render(true, true, tail("ab"), line({ text: "abcde", spans })), [
    "ab",
    "\u001b[0;3mcd\u001b[0me\n",
  ]);
});

test("notices explain what happened", () => {
  const recording = (
    state: "recording" | "degraded",
    lost: number,
  ): Message => ({
    type: "recording",
    recording: { state, lost, ...(state === "degraded" && { reason: "full" }) },
  });
  equal(
    render(
      true,
      true,
      event({ kind: "input", omitted: "echo" }),
      { type: "gap", from: 2, to: 5, reason: "damaged" },
      recording("recording", 0),
      recording("degraded", 0),
      recording("recording", 7),
      { type: "bye" },
    ),
    [
      "> (hidden)\n",
      "-- events 2 to 5 are missing (damaged)\n",
      "",
      "-- history is not being saved: full\n",
      "-- history is being saved again; 7 events lost\n",
      "-- the session has ended\n",
    ],
  );
});

await runSuite();
