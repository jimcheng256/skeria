// Application convention for complete snapshots. Only the outer sender
// number comes from the kernel. The publisher chooses a fresh instance ID
// on startup, and the reader chooses a fresh view ID when its parameters change.
export interface ViewKey {
  readonly publisher: string;
  readonly view: string;
}

export interface Snapshot extends ViewKey {
  readonly revision: number;
  readonly data: unknown;
  /** Echo the application request ID on replies. Omit it on broadcasts. */
  readonly request?: string;
}

function snapshot(value: unknown): value is Snapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "publisher" in value &&
    typeof value.publisher === "string" &&
    value.publisher.length > 0 &&
    "view" in value &&
    typeof value.view === "string" &&
    value.view.length > 0 &&
    "revision" in value &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    (!("request" in value) ||
      (typeof value.request === "string" && value.request.length > 0)) &&
    "data" in value &&
    value.data !== undefined
  );
}

// One binding per selected sender, instance and view on this connection.
// Discard it on disconnect or replacement. Incoming data cannot rebind it.
export class ViewState {
  readonly #sender: number;
  readonly #key: ViewKey;
  #pending: string | undefined;
  #current: Snapshot | undefined;

  constructor(sender: number, key: ViewKey) {
    if (
      !Number.isSafeInteger(sender) ||
      sender < 1 ||
      !key.publisher ||
      !key.view
    )
      throw new RangeError("invalid view binding");
    this.#sender = sender;
    this.#key = { publisher: key.publisher, view: key.view };
  }

  /** Undefined means unavailable. A snapshot carrying null is authoritative. */
  get current(): Snapshot | undefined {
    return this.#current;
  }

  /** Supply a fresh ID for each attempt, independent of the IPC request ID. */
  refresh(request: string) {
    if (!request) throw new RangeError("empty request ID");
    this.#pending = request;
    return { ...this.#key, request };
  }

  /** Pass the sender and delivery mode from the outer ephemeral notification. */
  receive(
    sender: number,
    mode: "directed" | "broadcast",
    value: unknown,
  ): "updated" | "confirmed" | "ignored" {
    if (
      sender !== this.#sender ||
      !snapshot(value) ||
      value.publisher !== this.#key.publisher ||
      value.view !== this.#key.view
    )
      return "ignored";
    if (mode === "directed") {
      if (!this.#pending || value.request !== this.#pending) return "ignored";
      this.#pending = undefined;
    } else if (value.request !== undefined) return "ignored";
    if (this.#current) {
      if (value.revision < this.#current.revision) return "ignored";
      if (value.revision === this.#current.revision)
        return mode === "directed" ? "confirmed" : "ignored";
    }
    this.#current = value;
    return "updated";
  }
}

// Keep across socket reconnects. Only a successful refresh resets the delay.
export class RefreshBackoff {
  #delay = 250;
  next() {
    const wait = this.#delay;
    this.#delay = Math.min(5000, wait * 2);
    return wait;
  }
  reset() {
    this.#delay = 250;
  }
}
