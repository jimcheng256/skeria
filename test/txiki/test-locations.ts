import { locate } from "../../src/runtime/locations.ts";
import { equal, runSuite, test } from "./suite.ts";

const defaults = {
  history: "/home/me/.local/share/skeria/history",
  logs: "/home/me/.local/state/skeria/log",
  runtime: "/home/me/.local/state/skeria/run",
  config: "/home/me/.config/skeria",
};

test("the defaults are used when nothing is set", () => {
  equal(locate({}, "/home/me"), defaults);
});

test("each variable moves only its own files", () => {
  const set = (variable: string) => locate({ [variable]: "/x/y/" }, "/home/me");
  equal(set("XDG_DATA_HOME"), { ...defaults, history: "/x/y/skeria/history" });
  equal(set("XDG_STATE_HOME"), {
    ...defaults,
    logs: "/x/y/skeria/log",
    runtime: "/x/y/skeria/run",
  });
  equal(set("XDG_RUNTIME_DIR"), { ...defaults, runtime: "/x/y/skeria" });
  equal(set("XDG_CONFIG_HOME"), { ...defaults, config: "/x/y/skeria" });
});

test("empty and relative values are ignored", () => {
  for (const value of ["", "data", "./data", "~/data"])
    equal(
      locate(
        {
          XDG_DATA_HOME: value,
          XDG_STATE_HOME: value,
          XDG_RUNTIME_DIR: value,
          XDG_CONFIG_HOME: value,
        },
        "/home/me",
      ),
      defaults,
      value,
    );
});

await runSuite();
