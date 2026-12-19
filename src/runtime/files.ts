import { tryLockFile } from "./darwin.ts";
import { hasCode } from "./errors.ts";
import type { Files } from "../storage/files.ts";

const readBytes = 64 * 1024;

/**
 * Make a directory, and its parents if they are missing. The runtime can do
 * this itself, but when the disk is full it reports only that the parent does
 * not exist.
 */
async function ensureDirectory(path: string): Promise<void> {
  const make = async () => {
    try {
      await tjs.makeDir(path, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  };
  try {
    await make();
  } catch (error) {
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (parent === "" || !hasCode(error, "ENOENT")) throw error;
    await ensureDirectory(parent);
    await make();
  }
}

/** Files on disk, readable only by their owner. */
export const systemFiles: Files = {
  ensureDirectory,

  async createDirectory(path) {
    await tjs.makeDir(path, { mode: 0o700 });
  },

  async createFile(path) {
    const file = await tjs.open(path, "wx", 0o600);
    return {
      async write(bytes, offset) {
        let written = 0;
        while (written < bytes.length)
          written += await file.write(
            bytes.subarray(written),
            offset + written,
          );
      },
      truncate: (size) => file.truncate(size),
      close: () => file.close(),
    };
  },

  async list(path) {
    const names: string[] = [];
    try {
      for await (const { name } of await tjs.readDir(path)) names.push(name);
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }
    return names;
  },

  async *read(path) {
    const file = await tjs.open(path, "r");
    try {
      const buffer = new Uint8Array(readBytes);
      for (let offset = 0; ;) {
        const count = await file.read(buffer, offset);
        if (count === null || count === 0) return;
        offset += count;
        yield buffer.subarray(0, count);
      }
    } finally {
      await file.close();
    }
  },

  async size(path) {
    try {
      return (await tjs.stat(path)).size;
    } catch (error) {
      if (hasCode(error, "ENOENT")) return 0;
      throw error;
    }
  },

  async rename(from, to) {
    await tjs.rename(from, to);
  },

  async remove(path) {
    try {
      await tjs.remove(path, { maxRetries: 3 });
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }
  },

  lock: (path) =>
    new Promise((resolve) => {
      resolve(tryLockFile(path));
    }),
};
