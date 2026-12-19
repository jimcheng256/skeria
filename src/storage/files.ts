/** The file operations that storage needs. Tests supply ones that fail. */
export interface Files {
  /** Make a directory and any missing parents. */
  ensureDirectory(path: string): Promise<void>;
  /** Make one directory. Rejects if it already exists. */
  createDirectory(path: string): Promise<void>;
  /** Create a file for writing. Rejects if it already exists. */
  createFile(path: string): Promise<OutputFile>;
  /** The names in a directory, or an empty list if it does not exist. */
  list(path: string): Promise<string[]>;
  /** Read a file in pieces. Each piece is valid only until the next. */
  read(path: string): AsyncGenerator<Uint8Array>;
}

export interface OutputFile {
  /** Write all the bytes at this offset, or reject after writing some or none. */
  write(bytes: Uint8Array, offset: number): Promise<void>;
  truncate(size: number): Promise<void>;
  close(): Promise<void>;
}
