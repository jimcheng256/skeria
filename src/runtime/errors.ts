/** Whether a system call failed with one of these codes. */
export const hasCode = (error: unknown, ...codes: readonly string[]): boolean =>
  error instanceof Error &&
  "code" in error &&
  codes.some((code) => code === error.code);

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
