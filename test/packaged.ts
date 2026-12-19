import { execFile } from "node:child_process";
import { resolve } from "node:path";

/** These tests drive the packaged executable, never the source. */
export const probe = resolve(import.meta.dirname, "../dist/skeria-probe");

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(file: string, args: string[]): Promise<Result> {
  return new Promise((done, fail) => {
    const options = { env: { PATH: "/nonexistent" }, timeout: 60_000 };
    execFile(file, args, options, (error, stdout, stderr) => {
      const code = error === null ? 0 : error.code;
      if (typeof code === "number") done({ code, stdout, stderr });
      else fail(error ?? new Error("no exit code"));
    });
  });
}
