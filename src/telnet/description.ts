import { version } from "../../package.json";

/** What Skeria tells a server about itself. */
export interface ClientDescription {
  readonly name: string;
  readonly version: string;
  /** A terminfo name. */
  readonly terminalType: string;
  /** The sum of the MTTS flags that apply. */
  readonly terminalFeatures: number;
  /** The size of a screen, from 0 to 65535 each. No client's window changes it. */
  readonly columns: number;
  readonly rows: number;
}

/** From the Mud Terminal Type Standard. */
export const mtts = {
  ansi: 1,
  utf8: 4,
  colors256: 8,
  trueColor: 256,
} as const;

/** Used unless the kernel is given another one before it connects. */
export const defaultDescription: ClientDescription = {
  name: "Skeria",
  version,
  terminalType: "xterm-256color",
  terminalFeatures: mtts.ansi + mtts.utf8 + mtts.colors256 + mtts.trueColor,
  columns: 100,
  rows: 24,
};
