import { messageOf } from "./errors.ts";
import { systemFiles } from "./files.ts";

/** A log larger than this is set aside when the next kernel starts. */
export const logFileBytes = 1_000_000;

/**
 * The kernel's log. console.log() cannot be used, because it blocks everything
 * when its reader is slow, and a detached process may have no reader.
 */
export class LogFile {
  readonly #file: tjs.FileHandle;
  #written: Promise<unknown> = Promise.resolve();

  private constructor(file: tjs.FileHandle) {
    this.#file = file;
  }

  /**
   * Continue the log at this path. If it is too large, it first becomes
   * `.old`, which replaces any earlier one. Only one process may do this.
   */
  static async open(path: string, limit = logFileBytes): Promise<LogFile> {
    let problem: unknown;
    try {
      if ((await systemFiles.size(path)) > limit)
        await tjs.rename(path, `${path}.old`);
    } catch (error) {
      // Too large a log is better than none.
      problem = error;
    }
    const log = new LogFile(await tjs.open(path, "a", 0o600));
    if (problem !== undefined)
      log.write(`cannot set the old log aside: ${messageOf(problem)}`);
    return log;
  }

  /** Never waits. A line that cannot be written is dropped. */
  write(event: string): void {
    const line = `${new Date().toISOString()} ${tjs.pid} ${event}\n`;
    const bytes = new TextEncoder().encode(line);
    this.#written = this.#written
      .then(() => this.#file.write(bytes))
      .catch(() => undefined);
  }

  async close(): Promise<void> {
    await this.#written;
    await this.#file.close();
  }
}
