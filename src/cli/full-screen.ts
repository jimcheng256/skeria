export interface Surroundings {
  /** Whether each of them is a terminal. */
  readonly input: boolean;
  readonly output: boolean;
  /** The TERM variable. */
  readonly term: string | undefined;
}

/** Whether a program here can take over the whole screen. */
export const canFillScreen = ({ input, output, term }: Surroundings) =>
  input && output && term !== "dumb";
