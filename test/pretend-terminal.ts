/* eslint no-control-regex: "off" -- These look for escape sequences. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

// Notes the terminal, its settings before and after, and how the program ended.
// Ctrl-C interrupts the program, and the wrapper outlives it as a shell would,
// to note the code. A handler, unlike ignoring it, does not pass to the program.
const wrapper = `notes=$1; shift
/bin/stty rows 30 cols 100
{ /usr/bin/tty; echo $$; /bin/stty -g; } >"$notes"
trap : INT
"$@"
code=$?
{ /bin/stty -g; echo $code; } >>"$notes"`;

// Node's pipes are sockets, which script(1) does not take as its input.
const launcher =
  '/bin/cat | /usr/bin/script -q /dev/null /bin/sh -c "$0" sh "$@"';

let count = 0;

/** A program in a pretend terminal, made by script(1), and what is on it. */
export class PretendTerminal {
  /** Everything that the program wrote. */
  raw = "";
  /** The rows by number, as text and as they were drawn. */
  readonly rows = new Map<number, string>();
  readonly styled = new Map<number, string>();
  #parsed = 0;
  readonly #notes: string;
  readonly #child;

  constructor(
    t: Pick<TestContext, "after">,
    folder: string,
    env: NodeJS.ProcessEnv,
    command: readonly string[],
  ) {
    this.#notes = join(folder, `terminal-${++count}`);
    this.#child = spawn(
      "/bin/sh",
      ["-c", launcher, wrapper, this.#notes, ...command],
      {
        env: { TERM: "xterm-256color", ...env },
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    this.#child.stdin.on("error", () => undefined);
    this.#child.stdout.setEncoding("utf8").on("data", (text: string) => {
      this.raw += text;
      this.#parse();
    });
    t.after(() => {
      this.hangUp();
    });
  }

  get #noted(): string[] {
    try {
      return readFileSync(this.#notes, "utf8").trimEnd().split("\n");
    } catch {
      return [];
    }
  }

  /** The wrapper notes the exit code last. */
  get hasEnded(): boolean {
    return this.#noted.length === 5;
  }

  /** The program's own process. */
  get pid(): number {
    const shell = this.#noted[1] ?? "";
    return Number(execFileSync("/usr/bin/pgrep", ["-P", shell]));
  }

  /** Wait for the first screen, and answer its question about the keyboard. */
  async ready(text: string): Promise<void> {
    await this.until(text);
    this.type(`\x1b[?${this.#keyboard}u\x1b[?62c`);
  }

  /** What the program asked to be told about keys, in the Kitty protocol. */
  get #keyboard(): number {
    return Number(/\x1b\[>(\d+)u/.exec(this.raw)?.[1] ?? 0);
  }

  /** Press and release a key, as a real terminal reports it. */
  press(key: "up" | "down" | "enter" | "ctrl+c" | "ctrl+t" | "ctrl+y"): void {
    const [press, release] = {
      up: ["\x1b[A", "\x1b[1;1:3A"],
      down: ["\x1b[B", "\x1b[1;1:3B"],
      enter: ["\r", "\x1b[13;1:3u"],
      "ctrl+c": ["\x1b[99;5u", "\x1b[99;5:3u"],
      "ctrl+t": ["\x1b[116;5u", "\x1b[116;5:3u"],
      "ctrl+y": ["\x1b[121;5u", "\x1b[121;5:3u"],
    }[key] as [string, string];
    const reportsReleases = (this.#keyboard & 2) !== 0;
    this.type(reportsReleases ? press + release : press);
  }

  type(text: string): void {
    this.#child.stdin.write(text);
  }

  /** Select with the mouse, from one column and row to another. */
  drag(from: readonly [number, number], to: readonly [number, number]): void {
    this.type(`\x1b[<0;${from.join(";")}M`);
    this.type(`\x1b[<32;${to.join(";")}M`);
    this.type(`\x1b[<0;${to.join(";")}m`);
  }

  resize(rows: number, columns: number): void {
    const size = ["rows", `${rows}`, "cols", `${columns}`];
    execFileSync("/bin/stty", ["-f", this.#noted[0] ?? "", ...size]);
  }

  /** Close the window. */
  hangUp(): void {
    try {
      // It fails if there is none, because the program has left.
      const parent = `${this.#child.pid ?? ""}`;
      execFileSync("/usr/bin/pkill", ["-KILL", "-P", parent, "script"]);
    } catch {
      // Nothing is left to close.
    }
    this.#child.stdin.destroy();
  }

  /** Rows are always drawn whole, so this needs no real terminal. */
  #parse(): void {
    const end = this.raw.lastIndexOf("\x1b[?2026l");
    if (end <= this.#parsed) return;
    const drawn = this.raw.slice(this.#parsed, end);
    this.#parsed = end;
    for (const part of drawn.split(/(?=\x1b\[\d+;1H\x1b\[2K|\x1b\[2J)/)) {
      if (part.startsWith("\x1b[2J")) this.rows.clear();
      const found = /^\x1b\[(\d+);1H\x1b\[2K([^]*)/.exec(part);
      if (found === null) continue;
      const [, row, styled = ""] = found;
      const text = styled.replace(
        /\x1b(\[[\d;:?]*[A-Za-z]|\][^\x07]*\x07)/g,
        "",
      );
      this.rows.set(Number(row), text.trimEnd());
      this.styled.set(Number(row), styled);
    }
  }

  /** The first row that has this text. */
  row(text: string): number | undefined {
    const rows = [...this.rows].sort(([a], [b]) => a - b);
    return rows.find(([, row]) => row.includes(text))?.[0];
  }

  has(text: string): boolean {
    return this.row(text) !== undefined;
  }

  show(): string {
    return [...this.rows]
      .sort(([a], [b]) => a - b)
      .map(([row, text]) => `${row} ${text}`)
      .join("\n");
  }

  async until(
    wanted: string | RegExp | (() => boolean),
    what = "",
    milliseconds = 5_000,
  ): Promise<void> {
    const test =
      typeof wanted === "string"
        ? () => this.has(wanted)
        : wanted instanceof RegExp
          ? () => [...this.rows.values()].some((row) => wanted.test(row))
          : wanted;
    const deadline = Date.now() + milliseconds;
    while (!test()) {
      assert.ok(
        Date.now() < deadline,
        `no ${typeof wanted === "function" ? what : String(wanted)}\n${this.show()}`,
      );
      await sleep(5);
    }
  }

  /**
   * Wait until the program ends, and check that the terminal is as it was.
   * Returns the exit code and what it printed after that.
   */
  async left(): Promise<{ code: number; after: string }> {
    const deadline = Date.now() + 5_000;
    while (!this.hasEnded) {
      assert.ok(Date.now() < deadline, `it goes on\n${this.show()}`);
      await sleep(5);
    }
    await sleep(20);
    const modes = new Map<string, string>();
    for (const [, mode = "", state = ""] of this.raw.matchAll(
      /\x1b\[\?(\d+)([hl])/g,
    ))
      modes.set(mode, state);
    for (const [mode, state] of modes)
      assert.equal(state, ["7", "25"].includes(mode) ? "h" : "l", mode);
    const times = (text: string) => this.raw.split(text).length;
    assert.equal(
      times(`\x1b[>${this.#keyboard}u`),
      times("\x1b[<u"),
      "the keyboard protocol",
    );
    const [, , before, after, code] = this.#noted;
    assert.equal(after, before, "the terminal's settings");
    const end = this.raw.lastIndexOf("\x1b[?1049l");
    return {
      code: Number(code),
      after: this.raw.slice(end).replace(/\x1b\[[\d;?]*[A-Za-z]/g, ""),
    };
  }
}
