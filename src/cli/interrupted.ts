/** The program was told to stop by a signal, and has cleaned up. */
export class Interrupted extends Error {
  override name = "Interrupted";
  /** What a shell reports for a program that the signal ended. */
  readonly exitCode: number;

  constructor(signal: string, number: number) {
    super(`stopped by ${signal}`);
    this.exitCode = 128 + number;
  }
}
