/*
 * Replaces the Node modules that Pi TUI imports while bundling for txiki.js.
 * terminal-image.js needs most of them only to look at tmux and to make file
 * links. stdin-buffer.js is an EventEmitter.
 */
const missing = (name: string) => (): never => {
  throw new Error(`${name} is not available in txiki.js`);
};

// node:child_process
export const execSync = missing("execSync");
// node:os
export const homedir = missing("homedir");
// node:path
export const isAbsolute = missing("isAbsolute");
export const resolve = missing("resolve");
// node:url
export const pathToFileURL = missing("pathToFileURL");
// node:perf_hooks
export const { performance } = globalThis;
// events
export class EventEmitter {
  readonly #listeners = new Map<string, ((value: unknown) => void)[]>();

  on(name: string, listener: (value: unknown) => void): this {
    this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), listener]);
    return this;
  }

  emit(name: string, value?: unknown): boolean {
    const listeners = this.#listeners.get(name) ?? [];
    for (const listener of listeners) listener(value);
    return listeners.length > 0;
  }
}
