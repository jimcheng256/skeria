import "../../src/tui/setup.ts";
import { Secret } from "../../src/tui/secret.ts";
import { equal, runSuite, test } from "./suite.ts";
import { unstyled } from "./tui-stage.ts";

function typed(...keys: string[]) {
  const sent: string[] = [];
  const secret = new Secret(() => undefined);
  secret.onSubmit = (text) => sent.push(text);
  for (const key of keys) secret.handleInput(key);
  return { secret, sent };
}

test("what is typed is sent but never drawn", () => {
  const { secret, sent } = typed("s", "3", "é", "市");
  const rows = secret.render(40);
  equal(unstyled(rows[1] ?? ""), "hidden: ••••");
  equal(/[s3é市]/.test(rows.join("").replace("hidden", "")), false);
  secret.handleInput("\r");
  equal(sent, ["s3é市"]);
  equal(secret.isEmpty, true);
});

test("editing", () => {
  equal(typed("a", "b", "\x7f", "c", "\r").sent, ["ac"]);
  equal(typed("\x7f", "\r").sent, [""]);
  equal(typed("a", "\x15", "b", "\r").sent, ["b"]);
  // Other control and cursor keys add nothing.
  equal(typed("a", "\x1b[A", "\x01", "\t", "\r").sent, ["a"]);
});

test("only the first line of a paste counts", () => {
  equal(typed("\x1b[200~one\ntwo\x1b[201~", "\r").sent, ["one"]);
  equal(typed("\x1b[200~\x1b[201~", "\r").sent, [""]);
});

test("it fits into a narrow terminal", () => {
  const { secret } = typed(...Array.from("x".repeat(100)));
  for (const width of [1, 5, 10, 11, 40])
    for (const row of secret.render(width))
      equal(Array.from(unstyled(row)).length <= width, true, `${width}`);
});

await runSuite();
