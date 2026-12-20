/* Pages of the current session make room by trimming earlier sessions. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, after, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { PretendTerminal } from "./pretend-terminal.ts";
import { ske, world } from "./world.ts";

const reconnectKey = "\x12";
const loadOlder = "\x1b[111;6u";
const toTop = "\x1b[1;5H";
const pageUp = "\x1b[5~";
const cap = 10_000;
const names = ["first", "second", "third", "fourth"] as const;
/** Lines each session says. The second has few, the fourth more than fit. */
const sizes = [5_000, 5, 4_990, 12_000] as const;

/** A build that loads all of the history by itself once left idle. */
let loadsAll = "";
let folder = "";
before(() => {
  folder = mkdtempSync(join(tmpdir(), "ske-backfill-all-"));
  const bundle = join(folder, "ske.js");
  loadsAll = join(folder, "ske");
  const aliases = execFileSync("sh", ["scripts/pi-tui-aliases.sh"], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/)
    .filter((alias) => alias !== "");
  execFileSync("tjs", [
    "bundle",
    "--log-level=warning",
    ...aliases,
    '--define:BUILD_HISTORY_BACKFILL="backfill-all"',
    "src/main.ts",
    bundle,
  ]);
  execFileSync("tjs", ["compile", bundle, loadsAll]);
});
after(() => {
  rmSync(folder, { recursive: true, force: true });
});

const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, at) => `${name} ${at + 1}\r\n`).join("");

/**
 * Three sessions end on one screen, which shows only the last five events of a
 * session that it joins. Then a fourth, with more lines than fit, is started
 * elsewhere, and the screen joins it.
 */
async function fourSessions(t: TestContext, program: string) {
  const it = await world(t);
  await it.start("demo");
  const stopLater = async () => {
    const { pid } = await it.status();
    t.after(() => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has stopped.
      }
    });
  };
  const screen = new PretendTerminal(t, it.root, it.env, [
    program,
    "play",
    "demo",
    "--last",
    "5",
  ]);
  await screen.ready("in control");
  for (let at = 0; at < 3; at++) {
    const name = names[at] ?? "";
    const game = await it.connection(at + 1);
    game.write(lines(name, sizes[at] ?? 0));
    await screen.until(`${name} ${sizes[at]}`, "", 20_000);
    game.end(`${name} ends.\r\n`);
    await screen.until("session ended");
    if (at < 2) {
      screen.type(reconnectKey);
      await screen.until(
        () => screen.has("in control") && !screen.has("session ended"),
        `the ${names[at + 1]} session`,
      );
      await stopLater();
    }
  }
  // The fourth session says everything before the screen joins it.
  for (let waited = 0; ; waited += 50) {
    const started = await it.run("start", "demo", "127.0.0.1", it.port);
    if (started.code === 0) break;
    assert.ok(waited < 5_000, started.stderr);
    await sleep(50);
  }
  await stopLater();
  const game = await it.connection(4);
  game.write(lines("fourth", sizes[3]));
  for (
    let waited = 0;
    (await it.status()).latest < sizes[3] + 1;
    waited += 50
  ) {
    assert.ok(waited < 20_000, "the kernel has not seen the game's lines");
    await sleep(50);
  }
  screen.type(reconnectKey);
  await screen.until(`fourth ${sizes[3]}`, "the fourth session", 20_000);
  return screen;
}

/** The text of each row, top to bottom, without the scrollbar. */
const texts = (screen: PretendTerminal) =>
  [...screen.rows]
    .sort(([a], [b]) => a - b)
    .map(([, row]) => row.replace(/\s*[│┃]$/, ""));

/** Where the first numbered line on the screen comes, in transcript order. */
function oldest(screen: PretendTerminal): number {
  for (const row of texts(screen)) {
    const found = /^(first|second|third|fourth) (\d+)$/.exec(row);
    if (found !== null)
      return (
        names.indexOf(found[1] as (typeof names)[number]) * 1e6 +
        Number(found[2])
      );
  }
  return -1;
}

const earlierShown = (screen: PretendTerminal) =>
  texts(screen).some((row) =>
    /^(first|second|third) \d+$|new session ·/.test(row),
  );

test("pages trim the earlier sessions in turn, oldest first", async (t) => {
  const screen = await fourSessions(t, ske);
  // Scrolled back into the third session, which the first page leaves alone.
  screen.type(pageUp);
  await screen.until(
    () =>
      screen.has("scrolled back") && /^third \d+$/.test(texts(screen)[0] ?? ""),
    "the third",
  );
  // Let the scrolling finish.
  await sleep(200);
  const viewed = texts(screen)[0];
  screen.type(loadOlder);
  await screen.until("earlier sessions trimmed");
  assert.equal(
    texts(screen)[0],
    viewed,
    `the view stays where it was\n${screen.show()}`,
  );

  // From the top, the oldest entry moves on with each page.
  screen.type(toTop);
  await screen.until(() => oldest(screen) < 1e6, "the first session");
  const seen = [oldest(screen)];
  for (let page = 1; ; page++) {
    assert.ok(page < 100, "too many pages");
    const was = oldest(screen);
    screen.type(loadOlder);
    await screen.until(
      () => oldest(screen) !== was || screen.has("scrollback is full"),
      `page ${page}`,
    );
    if (screen.has("scrollback is full")) break;
    seen.push(oldest(screen));
  }
  assert.deepEqual(
    seen,
    [...seen].sort((a, b) => a - b),
    "oldest first",
  );
  assert.ok(
    seen.some((at) => at >= 2e6 && at < 3e6),
    "the third session was trimmed last",
  );
  // Only the current session is left, and it fills the cap.
  screen.type(toTop);
  // The oldest that the cap leaves of the fourth session.
  await screen.until(
    () => oldest(screen) >= 3e6 && oldest(screen) < 3e6 + sizes[3] - cap + 10,
    "the top of the fourth session",
  );
  assert.equal(earlierShown(screen), false, screen.show());
  const first = oldest(screen) - 3e6;
  assert.ok(first > 1 && first < sizes[3] - cap + 10, `fourth ${first}`);
  screen.type(loadOlder);
  await screen.until("scrollback is full");
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});

test("left idle, a build that loads everything trims the earlier sessions", async (t) => {
  const screen = await fourSessions(t, loadsAll);
  // Fifty pages, each after half a second idle.
  await screen.until("scrollback is full", "", 60_000);
  screen.type(toTop);
  // The oldest that the cap leaves of the fourth session.
  await screen.until(
    () => oldest(screen) >= 3e6 && oldest(screen) < 3e6 + sizes[3] - cap + 10,
    "the top of the fourth session",
  );
  assert.equal(earlierShown(screen), false, screen.show());
  const first = oldest(screen) - 3e6;
  assert.ok(first > 1 && first < sizes[3] - cap + 10, `fourth ${first}`);
  screen.type("\x03");
  assert.equal((await screen.left()).code, 0);
});
