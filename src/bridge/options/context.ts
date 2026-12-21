/** What each Telnet connection gives the bridge's options. */
export interface BridgeContext {
  /** The client reported the size of its window. Neither is ever 0. */
  sized(columns: number, rows: number): void;
}
