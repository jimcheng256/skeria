/** The commands of ske. A game with one of these names is reached only with play. */
export const commandNames = [
  "start",
  "serve",
  "stop",
  "shutdown",
  "status",
  "play",
  "send",
  "disconnect",
  "version",
  "tail",
  "bridge",
  "list",
  "remove",
  "prune",
  "replay",
  "inspect",
  "help",
] as const;

export type CommandName = Exclude<(typeof commandNames)[number], "help">;

export const isCommandName = (name: string): boolean =>
  (commandNames as readonly string[]).includes(name);
