/*
 * Replaces the Node modules that Pi TUI imports while bundling for txiki.js.
 * terminal-image.js needs them only to look at tmux and to make file links.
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
