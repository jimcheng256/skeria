/** Where Skeria keeps its files, following the XDG Base Directory spec. */
export interface Locations {
  /** Session history. Data, because it cannot be recreated. */
  readonly history: string;
  readonly logs: string;
  /** Sockets and lock files. */
  readonly runtime: string;
  readonly config: string;
}

/**
 * Work out the locations without creating anything. As the spec requires, a
 * variable that is empty or not an absolute path is ignored.
 */
export function locate(
  environment: Readonly<Record<string, string | undefined>>,
  home: string,
): Locations {
  const base = (variable: string, fallback: string) => {
    const value = environment[variable];
    return value?.startsWith("/") ? value.replace(/\/+$/, "") : fallback;
  };
  const state = `${base("XDG_STATE_HOME", `${home}/.local/state`)}/skeria`;
  // macOS does not set XDG_RUNTIME_DIR. Its temporary folder is no substitute,
  // because the system can clean it up while a session is running.
  const runtime = base("XDG_RUNTIME_DIR", "");
  return {
    history: `${base("XDG_DATA_HOME", `${home}/.local/share`)}/skeria/history`,
    logs: `${state}/log`,
    runtime: runtime === "" ? `${state}/run` : `${runtime}/skeria`,
    config: `${base("XDG_CONFIG_HOME", `${home}/.config`)}/skeria`,
  };
}
