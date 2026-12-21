/*
 * Reading TOML. This is the only file that uses the TOML package, so that it
 * can be replaced, or vendored, without touching anything else. ESLint keeps it
 * that way.
 */
import { parse, TomlError } from "smol-toml";

/** The text is not valid TOML. Lines and columns count from 1. */
export class TomlSyntaxError extends Error {
  override name = "TomlSyntaxError";
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(message);
    this.line = line;
    this.column = column;
  }
}

/**
 * Parse a TOML document into plain values: strings, numbers, booleans, arrays
 * and tables, which are objects without a prototype of their own. A date or a
 * time is some other object, which callers that do not expect one can reject
 * as such.
 */
export function parseToml(text: string): Record<string, unknown> {
  try {
    return parse(text, { unsafeKeyBehaviour: "throw" });
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    // The package's message adds a heading and a picture of the line.
    const reason = (error.message.split("\n")[0] ?? "").replace(
      /^Invalid TOML document: /,
      "",
    );
    throw new TomlSyntaxError(reason, error.line, error.column);
  }
}
