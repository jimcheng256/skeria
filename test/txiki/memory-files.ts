import type { Files, Lock } from "../../src/storage/files.ts";

type Operation =
  | "directory"
  | "create"
  | "read"
  | "write"
  | "truncate"
  | "close"
  | "rename"
  | "remove"
  | "lock";

/** A file system in memory that can be told to fail. */
export class MemoryFiles implements Files {
  readonly directories = new Set<string>();
  readonly contents = new Map<string, Uint8Array>();
  /** The lock files that are held. */
  readonly held = new Set<string>();
  /** Set this to fail or delay an operation. Throw an error to fail it. */
  before: (operation: Operation, path: string) => void | Promise<void> = () =>
    undefined;
  /** Room left, in bytes. A write fills it and then fails, as a disk does. */
  room = Number.POSITIVE_INFINITY;
  opened = 0;
  closed = 0;

  async ensureDirectory(path: string): Promise<void> {
    await this.before("directory", path);
    this.directories.add(path);
  }

  async createDirectory(path: string): Promise<void> {
    await this.before("directory", path);
    if (this.directories.has(path)) throw new Error(`${path} exists`);
    this.directories.add(path);
  }

  async createFile(path: string) {
    await this.before("create", path);
    if (this.contents.has(path)) throw new Error(`${path} exists`);
    this.contents.set(path, new Uint8Array());
    this.opened++;
    return {
      write: async (bytes: Uint8Array, offset: number) => {
        await this.before("write", path);
        const fits = bytes.subarray(0, Math.min(bytes.length, this.room));
        const old = this.bytes(path);
        const size = Math.max(old.length, offset + fits.length);
        const next = new Uint8Array(size);
        next.set(old);
        next.set(fits, offset);
        this.contents.set(path, next);
        this.room -= fits.length;
        if (fits.length < bytes.length) throw new Error("no space left");
      },
      truncate: async (size: number) => {
        await this.before("truncate", path);
        const old = this.bytes(path);
        this.room += old.length - size;
        this.contents.set(path, old.slice(0, size));
      },
      close: async () => {
        await this.before("close", path);
        this.closed++;
      },
    };
  }

  list(path: string): Promise<string[]> {
    const names = [...this.directories, ...this.contents.keys()]
      .filter((it) => it.startsWith(`${path}/`))
      .map((it) => it.slice(path.length + 1))
      .filter((it) => !it.includes("/"));
    return Promise.resolve(names.reverse());
  }

  // Short pieces, so that lines and characters are divided between them.
  async *read(path: string): AsyncGenerator<Uint8Array> {
    await this.before("read", path);
    const bytes = this.bytes(path);
    for (let at = 0; at < bytes.length; at += 7)
      yield await Promise.resolve(bytes.slice(at, at + 7));
  }

  size(path: string): Promise<number> {
    return Promise.resolve(this.contents.get(path)?.length ?? 0);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.before("rename", from);
    if (!this.directories.delete(from))
      throw new Error(`${from} does not exist`);
    this.directories.add(to);
    for (const [path, bytes] of [...this.contents])
      if (path.startsWith(`${from}/`)) {
        this.contents.delete(path);
        this.contents.set(to + path.slice(from.length), bytes);
      }
    for (const path of [...this.held])
      if (path.startsWith(`${from}/`)) {
        this.held.delete(path);
        this.held.add(to + path.slice(from.length));
      }
  }

  async remove(path: string): Promise<void> {
    await this.before("remove", path);
    this.directories.delete(path);
    for (const name of [...this.contents.keys()])
      if (name === path || name.startsWith(`${path}/`))
        this.contents.delete(name);
  }

  async lock(path: string): Promise<Lock | undefined> {
    await this.before("lock", path);
    const directory = path.slice(0, path.lastIndexOf("/"));
    if (!this.directories.has(directory))
      throw new Error(`${directory} does not exist`);
    if (this.held.has(path)) return undefined;
    const name = path.slice(directory.length);
    this.held.add(path);
    return {
      release: () => {
        // The directory may have been renamed since.
        for (const it of [
          path,
          directory.replace("/h/", "/h/.removing-") + name,
        ])
          this.held.delete(it);
      },
    };
  }

  bytes(path: string): Uint8Array {
    const bytes = this.contents.get(path);
    if (bytes === undefined) throw new Error(`${path} does not exist`);
    return bytes;
  }
}
