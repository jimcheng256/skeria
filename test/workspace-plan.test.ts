import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

function fixture(t: TestContext) {
  const home = mkdtempSync("/tmp/workspace preview ");
  t.after(() => {
    rmSync(home, { force: true, recursive: true });
  });
  const folder = join(home, "skeria");
  mkdirSync(folder);
  const config = (text: string) => {
    writeFileSync(join(folder, "workspaces.toml"), text);
  };
  writeFileSync(
    join(folder, "config.toml"),
    '[games.demo]\nhost="localhost"\nport=4000\n',
  );
  const marker = join(home, "ran");
  const launcher = join(home, "layout tool");
  for (const name of ["ske", "layout tool", "view"])
    writeFileSync(join(home, name), '#!/bin/sh\n: > "$MARKER"\n', {
      mode: 0o755,
    });
  const profile = `[profiles.dev]
game = "demo"
launcher = ["${launcher}", "--tab", "Play and develop"]
[profiles.dev.clients]
first = ["view", "a b", "$HOME", ";"]
second = ["view"]
`;
  config(profile);
  function run(...args: string[]) {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/workspace-plan.ts"), ...args],
      {
        encoding: "utf8",
        env: { HOME: home, PATH: home, XDG_CONFIG_HOME: home, MARKER: marker },
        timeout: 10000,
      },
    );
    assert.ifError(result.error);
    assert.equal(existsSync(marker), false, "preview ran a tool");
    return result;
  }
  return { run, config, profile, launcher, home };
}

test("fresh preview keeps arguments literal and plans a single play command", (t) => {
  const { run, launcher } = fixture(t);
  const r = run("dev");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), {
    profile: "dev",
    game: "demo",
    launcher: {
      role: "launcher",
      action: "layout",
      argv: [launcher, "--tab", "Play and develop", "demo"],
    },
    tui: {
      role: "tui",
      action: "start-and-join",
      argv: ["ske", "play", "demo"],
    },
    clients: [
      {
        role: "first",
        action: "attach",
        argv: ["view", "a b", "$HOME", ";", "demo"],
      },
      { role: "second", action: "attach", argv: ["view", "demo"] },
    ],
    missing: [],
  });
});

test("reattachment distinguishes surviving clients from missing tools", (t) => {
  const { run, home } = fixture(t);
  rmSync(join(home, "view"));
  const partial = run("dev", "--running", "--reuse", "first");
  assert.equal(partial.status, 1);
  const plan = JSON.parse(partial.stdout) as {
    tui: { action: string };
    clients: { action: string }[];
    missing: string[];
  };
  assert.equal(plan.tui.action, "join");
  assert.deepEqual(
    plan.clients.map((c) => c.action),
    ["reuse", "missing"],
  );
  assert.deepEqual(plan.missing, ["second"]);
  const again = run(
    "dev",
    "--running",
    "--reuse",
    "first",
    "--reuse",
    "second",
  );
  assert.equal(again.status, 0, again.stderr);
});

test("preview reports unavailable launch and play commands together", (t) => {
  const { run, launcher, home } = fixture(t);
  rmSync(launcher);
  rmSync(join(home, "ske"));
  const r = run("dev");
  assert.equal(r.status, 1);
  assert.deepEqual((JSON.parse(r.stdout) as { missing: string[] }).missing, [
    "launcher",
    "tui",
  ]);
});

test("invalid profiles and unsupported options never produce a plan", (t) => {
  const { run, profile, config } = fixture(t);
  function refuses(reason: RegExp, ...args: string[]) {
    const r = run(...args);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, reason);
  }
  refuses(/Unknown profile/, "other");
  refuses(/Usage/, "dev", "--reuse", "first");
  refuses(/Unknown client/, "dev", "--running", "--reuse", "other");
  refuses(/Unknown option/, "dev", "--launch");
  config(profile.replace('"demo"', '"unknown"'));
  refuses(/defined in config/, "dev");
  config(profile.replace("launcher =", "launch ="));
  refuses(/Unknown profile setting/, "dev");
  config(profile.replace('["view"]', '"view"'));
  refuses(/string array/, "dev");
  config(profile.replace('["view"]', '["./view"]'));
  refuses(/absolute path/, "dev");
});
