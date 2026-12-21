import { TelnetPeer } from "../../src/bridge/telnet-peer.ts";
import { maximumTypedBytes } from "../../src/bridge/typed-lines.ts";
import { equal, runSuite, test } from "./suite.ts";

const IAC = 255;
const [WILL, WONT, DO, DONT, SB, SE] = [251, 252, 253, 254, 250, 240];
const [GA, EOR, EC, EL, NOP] = [249, 239, 247, 248, 241];
const [ECHO, SGA, TTYPE, EOR_OPTION, NAWS] = [1, 3, 24, 25, 31];

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string" ? [...new TextEncoder().encode(part)] : part,
    ),
  );

/** A peer and everything that it reports, in order. */
function connect() {
  const log: unknown[] = [];
  const peer = new TelnetPeer({
    send: (sent) => log.push(["send", ...sent]),
    typed: (typed) =>
      log.push(typed.kind === "line" ? ["line", typed.text] : ["too-long"]),
    sized: (columns, rows) => log.push(["sized", columns, rows]),
    diagnostic: (message) => log.push(["diagnostic", message]),
  });
  const taken = () => log.splice(0);
  return { peer, taken };
}

test("the bridge offers EOR and asks for the window size", () => {
  const { peer, taken } = connect();
  peer.start();
  equal(taken(), [["send", IAC, WILL, EOR_OPTION, IAC, DO, NAWS]]);
});

test("prompts are marked with GA until the client agrees to EOR", () => {
  const { peer, taken } = connect();
  peer.start();
  taken();
  peer.prompt();
  equal(taken(), [["send", IAC, GA]], "before the answer");
  peer.receive(bytes([IAC, DO, EOR_OPTION]));
  equal(taken(), [], "no reply to an answer");
  equal(peer.marksWithEor, true);
  peer.prompt();
  equal(taken(), [["send", IAC, EOR]]);
  peer.receive(bytes([IAC, DONT, EOR_OPTION]));
  equal(taken(), [["send", IAC, WONT, EOR_OPTION]]);
  peer.prompt();
  equal(taken(), [["send", IAC, GA]], "after a refusal");
});

test("everything else that a client offers or asks for is refused", () => {
  const { peer, taken } = connect();
  peer.receive(
    bytes(
      [IAC, DO, SGA, IAC, WILL, SGA, IAC, WILL, TTYPE, IAC, DO, ECHO],
      [IAC, WILL, ECHO, IAC, DO, 201, IAC, WILL, 201],
    ),
  );
  equal(taken(), [
    ["send", IAC, WONT, SGA],
    ["send", IAC, DONT, SGA],
    ["send", IAC, DONT, TTYPE],
    ["send", IAC, WONT, ECHO],
    ["send", IAC, DONT, ECHO],
    ["send", IAC, WONT, 201],
    ["send", IAC, DONT, 201],
  ]);
});

test("input is hidden by offering to echo, and shown again", () => {
  const { peer, taken } = connect();
  peer.hidesInput = true;
  equal(taken(), [["send", IAC, WILL, ECHO]]);
  peer.receive(bytes([IAC, DO, ECHO]));
  equal(taken(), [], "agreed");
  peer.hidesInput = true;
  equal(taken(), [], "nothing more to ask");
  peer.hidesInput = false;
  equal(taken(), [["send", IAC, WONT, ECHO]]);
  peer.receive(bytes([IAC, DONT, ECHO]));
  equal(taken(), []);
  equal(peer.hidesInput, false);
  // Shown again before the client agreed to hide it.
  peer.hidesInput = true;
  peer.hidesInput = false;
  peer.receive(bytes([IAC, DO, ECHO]));
  equal(taken(), [
    ["send", IAC, WILL, ECHO],
    ["send", IAC, WONT, ECHO],
  ]);
});

test("the client's window size is reported once it is known", () => {
  const { peer, taken } = connect();
  peer.start();
  taken();
  // A size can arrive with the agreement, before the bridge has heard it.
  peer.receive(bytes([IAC, SB, NAWS, 0, 100, 0, 24, IAC, SE]));
  peer.receive(bytes([IAC, WILL, NAWS]));
  // 255 columns arrive escaped.
  peer.receive(bytes([IAC, SB, NAWS, 0, IAC, IAC, 1, 0, IAC, SE]));
  equal(taken(), [
    ["sized", 100, 24],
    ["sized", 255, 256],
  ]);
  peer.receive(bytes([IAC, SB, NAWS, 0, 0, 0, 24, IAC, SE]));
  equal(taken(), [], "a size of 0 is unknown");
  peer.receive(bytes([IAC, SB, NAWS, 0, 80, 0, IAC, SE]));
  equal(taken(), [["diagnostic", "ignored a window size of 3 bytes, not 4"]]);
  peer.receive(bytes([IAC, WONT, NAWS]));
  peer.receive(bytes([IAC, SB, NAWS, 0, 80, 0, 24, IAC, SE]));
  equal(taken(), [
    ["send", IAC, DONT, NAWS],
    ["diagnostic", "ignored subnegotiation for option 31"],
  ]);
});

test("a window size is ignored from a client that was never asked", () => {
  const { peer, taken } = connect();
  peer.receive(bytes([IAC, SB, NAWS, 0, 80, 0, 24, IAC, SE]));
  equal(taken(), [["diagnostic", "ignored subnegotiation for option 31"]]);
});

test("output is UTF-8, and a CR alone is followed by NUL", () => {
  const { peer, taken } = connect();
  peer.write("ÿ \u001b[1mbold\u001b[0m");
  peer.write("a\rb\r\nc\r");
  peer.write("");
  peer.newline();
  equal(taken(), [
    ["send", ...bytes("ÿ \u001b[1mbold\u001b[0m")],
    ["send", ...bytes("a\r", [0], "b\r\nc\r", [0])],
    ["send", 13, 10],
  ]);
});

test("lines end at CR LF, CR NUL, CR or LF", () => {
  const { peer, taken } = connect();
  peer.receive(bytes("north\r\nsouth\r", [0], "east\nwest\rup\r\r\n\n"));
  equal(taken(), [
    ["line", "north"],
    ["line", "south"],
    ["line", "east"],
    ["line", "west"],
    ["line", "up"],
    ["line", ""],
    ["line", ""],
  ]);
});

test("typing can be corrected, and control characters are dropped", () => {
  const { peer, taken } = connect();
  peer.receive(bytes("nor\bh\u007frth, café\b\be\u0001\u001b\t!\r\n"));
  peer.receive(bytes("drop", [IAC, EL], "say h", [IAC, EC, IAC, EC], "hi\r\n"));
  equal(taken(), [
    ["line", "north, cae\t!"],
    ["line", "sayhi"],
  ]);
  peer.receive(bytes("\b\b\r\n"));
  equal(taken(), [["line", ""]], "nothing to erase");
});

test("a command between CR and LF does not split them", () => {
  const { peer, taken } = connect();
  peer.receive(bytes("look\r", [IAC, NOP], "\nnext\r\n"));
  equal(taken(), [
    ["line", "look"],
    ["line", "next"],
  ]);
});

test("invalid UTF-8 and an escaped 255 become U+FFFD", () => {
  const { peer, taken } = connect();
  peer.receive(bytes("a", [IAC, IAC, 0xc3], "b\r\n"));
  equal(taken(), [["line", "a\ufffd\ufffdb"]]);
});

test("a line that the kernel would refuse is reported, not cut", () => {
  const { peer, taken } = connect();
  const longest = "x".repeat(maximumTypedBytes);
  peer.receive(bytes(longest, "\r\n"));
  equal(taken(), [["line", longest]], "the longest");
  peer.receive(bytes(longest, "y\r\nnext\r\n"));
  equal(taken(), [["too-long"], ["line", "next"]], "one byte more");
  peer.receive(bytes(longest.slice(1), "é\b\r\n"));
  equal(taken(), [["too-long"]], "a character that does not fit");
  peer.receive(bytes(longest.slice(2), "é\b!\r\n"));
  equal(taken(), [["line", `${longest.slice(2)}!`]], "erased in time");
});

test("a line without its ending is dropped when the client leaves", () => {
  const { peer, taken } = connect();
  peer.receive(bytes("quit\r\nhalf", [0xc3]));
  peer.end();
  equal(taken(), [["line", "quit"]]);
});

/** Everything a client might send, with every boundary that matters. */
const session = bytes(
  [IAC, DO, EOR_OPTION, IAC, WILL, NAWS],
  [IAC, SB, NAWS, 0, 120, 0, 40, IAC, SE],
  "look\r",
  [0],
  "say café ",
  [0xe2, 0x9c, 0x93],
  "\r\n",
  [IAC, DO, SGA],
  "x\by",
  [IAC, EC],
  "z\r",
  [IAC, NOP],
  "\n",
  [IAC, SB, NAWS, 0, IAC, IAC, 0, 50, IAC, SE],
  "\npass\rword\r\n",
  [IAC, DONT, EOR_OPTION],
);

function feed(pieces: Uint8Array[]): unknown[] {
  const { peer, taken } = connect();
  peer.start();
  taken();
  for (const piece of pieces) peer.receive(piece);
  peer.end();
  return taken();
}

test("where reads end changes nothing", () => {
  const whole = feed([session]);
  equal(whole, [
    ["sized", 120, 40],
    ["line", "look"],
    ["line", "say café ✓"],
    ["send", IAC, WONT, SGA],
    ["line", "z"],
    ["sized", 255, 50],
    ["line", ""],
    ["line", "pass"],
    ["line", "word"],
    ["send", IAC, WONT, EOR_OPTION],
  ]);
  for (let at = 1; at < session.length; at++) {
    const split = feed([session.subarray(0, at), session.subarray(at)]);
    equal(split, whole, `split at ${at}`);
  }
  const single = feed(Array.from(session, (byte) => new Uint8Array([byte])));
  equal(single, whole, "one byte at a time");
});

await runSuite();
