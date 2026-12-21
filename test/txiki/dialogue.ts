import project from "../../package.json" with { type: "json" };

/**
 * One step of the synthetic session, which is specified in
 * .ai/archive/first-release/stage-0-fixture.md.
 */
export interface Step {
  /** Server text, an automatic kernel reply, or a client command. */
  readonly from: "server" | "kernel" | "client";
  readonly bytes: Uint8Array;
}

const step = (from: Step["from"], hex: string): Step => ({
  from,
  bytes: Uint8Array.from(hex.split(" "), (byte) => Number.parseInt(byte, 16)),
});

/**
 * Announces NAWS, SGA, TTYPE and CHARSET and asks for EOR and GMCP, as the first
 * bytes on every connection.
 */
export const greeting: Step = step(
  "kernel",
  "ff fb 1f ff fb 03 ff fb 18 ff fb 2a ff fd 19 ff fd c9",
);

const gmcp = (text: string) =>
  `ff fa c9 ${Array.from(text, (it) => it.charCodeAt(0).toString(16)).join(" ")} ff f0`;
const introduction = [
  `Core.Hello ${JSON.stringify({ client: "Skeria", version: project.version })}`,
  'Core.Supports.Set ["Char 1","Room 1"]',
]
  .map(gmcp)
  .join(" ");

/** What follows the greeting. */
export const dialogue: readonly Step[] = [
  step(
    "server",
    "57 65 6c 63 6f 6d 65 20 74 6f 20 46 69 78 74 75 72 65 2e 0d 0a",
  ),
  step("server", "ff fb 19 ff fb 03 ff fd 1f ff fb c9"),
  step("kernel", `ff fe 03 ff fa 1f 00 64 00 18 ff f0 ${introduction}`),
  step("server", "4e 61 6d 65 3a 20"),
  step("client", "74 65 73 74 65 72 0d 0a"),
  step("server", "50 61 73 73 77 6f 72 64 3a 20 ff fb 01 ff f9"),
  step("kernel", "ff fd 01"),
  step("client", "73 79 6e 74 68 65 74 69 63 2d 70 61 73 73 0d 0a"),
  step("server", "ff fc 01 0d 0a 43 61 66 c3"),
  step("kernel", "ff fe 01"),
  step("server", "a9 20 53 71 75 61 72 65 0d 0a 3e 20 ff ef"),
  step("client", "6e 6f 72 74 68 0d 0a"),
  step("server", "41 20 63 72 6f 77 20 63 61 77 73 2e 0d 0a"),
  step(
    "server",
    "1b 5b 33 32 6d 4e 6f 72 74 68 20 52 6f 61 64 1b 5b 30 6d 0d 0a 3e 20 ff ef",
  ),
  step("client", "6c 6f 6f 6b 0d 0a"),
  step("server", "4e 6f 72 74 68 20 52 6f"),
];

/**
 * What the protocol layer reports for the session, before lines are assembled.
 * Adjacent text is merged. Input sent under ECHO has no body.
 */
export const expectedProtocol: readonly (readonly string[])[] = [
  ["text", "Welcome to Fixture.\n"],
  ["option", "remote 25 on"],
  ["option", "local 31 on"],
  ["window", "100x24"],
  ["option", "remote 201 on"],
  ["gmcp", "sent", "Core.Hello"],
  ["gmcp", "sent", "Core.Supports.Set"],
  ["text", "Name: "],
  ["input", "tester"],
  ["text", "Password: "],
  ["option", "remote 1 on"],
  ["prompt", "ga"],
  ["input"],
  ["option", "remote 1 off"],
  ["text", "\nCafé Square\n> "],
  ["prompt", "eor"],
  ["input", "north"],
  ["text", "A crow caws.\n\u001b[32mNorth Road\u001b[0m\n> "],
  ["prompt", "eor"],
  ["input", "look"],
  ["text", "North Ro"],
];

/** The record specified for the session, exactly as many events as this. */
export const expectedRecord: readonly (readonly string[])[] = [
  ["connection", "open"],
  ["line", "newline", "Welcome to Fixture."],
  ["option", "remote 25 on"],
  ["option", "local 31 on"],
  ["window", "100x24"],
  ["option", "remote 201 on"],
  ["gmcp", "sent", "Core.Hello"],
  ["gmcp", "sent", "Core.Supports.Set"],
  ["input", "tester"],
  ["option", "remote 1 on"],
  ["line", "ga", "Name: Password: "],
  ["input"],
  ["option", "remote 1 off"],
  ["line", "newline", ""],
  ["line", "newline", "Café Square"],
  ["line", "eor", "> "],
  ["input", "north"],
  ["line", "newline", "A crow caws."],
  ["line", "newline", "North Road"],
  ["line", "eor", "> "],
  ["input", "look"],
  ["line", "closed", "North Ro"],
  ["connection", "remote"],
];
