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

  static async open(path: string): Promise<LogFile> {
    return new LogFile(await tjs.open(path, "a", 0o600));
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
