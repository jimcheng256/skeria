/** Whether a system call failed with one of these codes. */
export const hasCode = (error: unknown, ...codes: readonly string[]): boolean =>
  error instanceof Error &&
  "code" in error &&
  codes.some((code) => code === error.code);

/** The code of an error, if it has one that is text. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
