import { defaultDescription } from "../../src/telnet/description.ts";
import { Negotiation } from "../../src/telnet/negotiation.ts";
import type { TelnetOption } from "../../src/telnet/options/option.ts";
import { DO, DONT, WILL, WONT } from "../../src/telnet/tokenizer.ts";
import { equal, runSuite, test } from "./suite.ts";

/** Options that do not exist, because the negotiation knows none by name. */
function negotiate(options: (log: unknown[]) => TelnetOption[]) {
  const log: unknown[] = [];
  const negotiation = new Negotiation(options(log), defaultDescription, {
    reply: (bytes) => log.push(["reply", ...bytes]),
    option: (...change) => log.push(change),
    report: (report) => log.push(report),
    diagnostic: (message) => log.push(message),
  });
  const taken = () => log.splice(0);
  return { negotiation, taken };
}

test("an option hears of changes after the answer is sent", () => {
  const { negotiation, taken } = negotiate((log) => [
    {
      code: 200,
      accepts: ["local"],
      open: (channel) => ({
        changed: (side, enabled) => {
          log.push(["changed", side, enabled]);
          channel.send([1, 255, 2]);
        },
      }),
    },
  ]);
  negotiation.receive(DO, 200);
  equal(taken(), [
    ["reply", 255, 251, 200],
    ["local", 200, true],
    ["changed", "local", true],
    ["reply", 255, 250, 200, 1, 255, 255, 2, 255, 240],
  ]);
  negotiation.receive(DO, 200);
  equal(taken(), [], "no answer to what is already so");
  negotiation.receive(DONT, 200);
  equal(taken().slice(0, 3), [
    ["reply", 255, 252, 200],
    ["local", 200, false],
    ["changed", "local", false],
  ]);
  negotiation.receive(DONT, 200);
  equal(taken(), []);
});

test("only the listed sides are accepted", () => {
  const { negotiation, taken } = negotiate(() => [
    { code: 200, accepts: ["remote"] },
    { code: 201, accepts: ["local", "remote"] },
  ]);
  for (const option of [199, 200, 201]) {
    negotiation.receive(DO, option);
    negotiation.receive(WILL, option);
  }
  equal(taken(), [
    ["reply", 255, WONT, 199],
    ["reply", 255, DONT, 199],
    ["reply", 255, WONT, 200],
    ["reply", 255, DO, 200],
    ["remote", 200, true],
    ["reply", 255, WILL, 201],
    ["local", 201, true],
    ["reply", 255, DO, 201],
    ["remote", 201, true],
  ]);
});

test("a subnegotiation reaches an option only while it is on", () => {
  const { negotiation, taken } = negotiate((log) => [
    {
      code: 200,
      accepts: ["local", "remote"],
      open: () => ({
        receive: (payload) => {
          log.push([...payload]);
        },
      }),
    },
    { code: 201, accepts: ["remote"] },
  ]);
  const payload = new Uint8Array([7]);
  negotiation.subnegotiation(200, payload);
  equal(taken(), ["ignored subnegotiation for option 200"]);
  negotiation.receive(WILL, 200);
  negotiation.receive(DO, 200);
  negotiation.receive(WONT, 200);
  taken();
  negotiation.subnegotiation(200, payload);
  equal(taken(), [[7]], "one side is enough");
  negotiation.receive(DONT, 200);
  taken();
  negotiation.subnegotiation(200, payload);
  equal(taken(), ["ignored subnegotiation for option 200"]);
  negotiation.receive(WILL, 201);
  taken();
  negotiation.subnegotiation(201, payload);
  equal(taken(), ["ignored subnegotiation for option 201"]);
});

test("everything is announced at once, in order", () => {
  const { negotiation, taken } = negotiate(() => [
    { code: 202, accepts: ["local", "remote"], asks: "local" },
    { code: 200, accepts: ["local"] },
    { code: 201, accepts: ["remote"], asks: "remote" },
  ]);
  negotiation.start();
  equal(taken(), [["reply", 255, WILL, 202, 255, DO, 201]]);
  // The answer to one side says nothing about the other.
  negotiation.receive(WILL, 202);
  negotiation.receive(DO, 202);
  equal(taken(), [
    ["reply", 255, DO, 202],
    ["remote", 202, true],
    ["local", 202, true],
  ]);
});

test("an option listens from the offer until a refusal", () => {
  const begin = () => {
    const { negotiation, taken } = negotiate((log) => [
      {
        code: 200,
        accepts: ["local"],
        asks: "local",
        open: () => ({
          receive: (payload) => {
            log.push([...payload]);
          },
        }),
      },
    ]);
    const hears = () => {
      taken();
      negotiation.subnegotiation(200, new Uint8Array([7]));
      return JSON.stringify(taken()) === "[[7]]";
    };
    return { negotiation, hears };
  };
  const { negotiation, hears } = begin();
  equal(hears(), false, "before the offer");
  negotiation.start();
  equal(hears(), true, "before the answer");
  negotiation.receive(DO, 200);
  equal(hears(), true, "while on");
  negotiation.receive(DONT, 200);
  equal(hears(), false, "once off");

  const refused = begin();
  refused.negotiation.start();
  refused.negotiation.receive(DONT, 200);
  equal(refused.hears(), false, "once refused");
});

test("an option can listen while it is off", () => {
  const { negotiation, taken } = negotiate((log) => [
    {
      code: 200,
      accepts: ["remote"],
      alwaysListens: true,
      open: () => ({
        receive: (payload) => {
          log.push([...payload]);
        },
      }),
    },
  ]);
  negotiation.subnegotiation(200, new Uint8Array([7]));
  negotiation.receive(WONT, 200);
  negotiation.subnegotiation(200, new Uint8Array([8]));
  equal(taken(), [[7], [8]]);
});

test("an option can be asked for, once", () => {
  for (const [side, ask, yes, no, refusal] of [
    ["remote", DO, WILL, WONT, DONT],
    ["local", WILL, DO, DONT, WONT],
  ] as const) {
    const begin = () => {
      const { negotiation, taken } = negotiate(() => [
        { code: 199, accepts: [side] },
        { code: 200, accepts: [side], asks: side },
      ]);
      negotiation.start();
      equal(taken(), [["reply", 255, ask, 200]]);
      return { negotiation, taken };
    };
    // Accepted: our request was the reply. Later changes need one again.
    const { negotiation, taken } = begin();
    equal(negotiation.isEnabled(side, 200), false, "not before the answer");
    negotiation.receive(yes, 200);
    equal(taken(), [[side, 200, true]]);
    negotiation.receive(yes, 200);
    equal(taken(), []);
    negotiation.receive(no, 200);
    equal(taken(), [
      ["reply", 255, refusal, 200],
      [side, 200, false],
    ]);
    negotiation.receive(yes, 200);
    equal(taken(), [
      ["reply", 255, ask, 200],
      [side, 200, true],
    ]);

    // Refused, which is final for us but not for the server.
    const other = begin();
    other.negotiation.receive(no, 200);
    other.negotiation.receive(no, 200);
    equal(other.taken(), []);
    other.negotiation.receive(yes, 200);
    equal(other.taken(), [
      ["reply", 255, ask, 200],
      [side, 200, true],
    ]);
  }
});

test("an answer to a request is accepted on a side that offers are not", () => {
  const { negotiation, taken } = negotiate(() => [{ code: 200, accepts: [] }]);
  negotiation.receive(DO, 200);
  equal(taken(), [["reply", 255, WONT, 200]], "an offer is refused");
  negotiation.request("local", 200, true);
  equal(taken(), [["reply", 255, WILL, 200]]);
  equal(negotiation.isEnabled("local", 200), false, "not before the answer");
  negotiation.receive(DO, 200);
  equal(taken(), [["local", 200, true]], "no reply to an answer");
  negotiation.request("local", 200, true);
  equal(taken(), [], "nothing to ask for");
  negotiation.request("local", 200, false);
  equal(
    taken(),
    [
      ["reply", 255, WONT, 200],
      ["local", 200, false],
    ],
    "off at once",
  );
  negotiation.receive(DONT, 200);
  equal(taken(), [], "the agreement needs no answer");
  negotiation.receive(DO, 200);
  equal(taken(), [["reply", 255, WONT, 200]], "a new offer is refused");
});

test("a refused request leaves the option off", () => {
  const { negotiation, taken } = negotiate(() => [{ code: 200, accepts: [] }]);
  negotiation.request("remote", 200, true);
  negotiation.receive(WONT, 200);
  equal(taken(), [["reply", 255, DO, 200]]);
  equal(negotiation.isEnabled("remote", 200), false);
});

test("a request waits for the answer to the one before it", () => {
  const { negotiation, taken } = negotiate(() => [{ code: 200, accepts: [] }]);
  // On, then off before the answer: the answer turns it on, and it is turned
  // off again at once.
  negotiation.request("local", 200, true);
  negotiation.request("local", 200, false);
  equal(taken(), [["reply", 255, WILL, 200]]);
  negotiation.receive(DO, 200);
  equal(taken(), [
    ["local", 200, true],
    ["reply", 255, WONT, 200],
    ["local", 200, false],
  ]);
  negotiation.receive(DONT, 200);
  equal(taken(), []);
  // On, off and on again before the answer: only the last counts.
  negotiation.request("local", 200, true);
  negotiation.request("local", 200, false);
  negotiation.request("local", 200, true);
  negotiation.receive(DO, 200);
  equal(taken(), [
    ["reply", 255, WILL, 200],
    ["local", 200, true],
  ]);
  // Off, then on before the agreement: asked for again once it comes.
  negotiation.request("local", 200, false);
  negotiation.request("local", 200, true);
  negotiation.receive(DONT, 200);
  equal(taken(), [
    ["reply", 255, WONT, 200],
    ["local", 200, false],
    ["reply", 255, WILL, 200],
  ]);
  negotiation.receive(DO, 200);
  equal(taken(), [["local", 200, true]]);
});

test("only listed options can be requested", () => {
  const { negotiation } = negotiate(() => []);
  let thrown = false;
  try {
    negotiation.request("local", 200, true);
  } catch (error) {
    thrown = error instanceof RangeError;
  }
  equal(thrown, true);
});

await runSuite();
