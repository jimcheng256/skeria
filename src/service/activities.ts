/* What clients do over time, for all to see. The kernel gives it no meaning. */
import type { Clock } from "../clock.ts";
import type {
  ActivityEvent,
  ActivityOutcome,
  ActivityStatus,
  ClientOrigin,
} from "../session/event.ts";
import { isName, isObject, isShortLine, jsonBytes } from "./commands.ts";
import type { Message } from "./messages.ts";

/** How many activities of one client can be running. */
export const maximumActivities = 4;
/** How often one can be updated in a second, since each update is recorded. */
export const maximumUpdates = 10;
export const maximumStatusBytes = 4 * 1024;
/** The same for the data of its end. */
export const maximumEndDataBytes = 4 * 1024;
const maximumFields = 6;

const states = ["running", "waiting", "paused", "attention"] as const;

export const isActivityType = isName;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The status without fields that nobody knows, or what is wrong with it. */
export function parseStatus(value: unknown): ActivityStatus | string {
  if (!isObject(value)) return '"status" must be an object';
  const { title, state = "running", progress, fields = [], text } = value;
  if (!isShortLine(title))
    return '"title" must be one line of up to 200 characters';
  const known = states.find((one) => one === state);
  if (known === undefined)
    return `"state" must be one of ${states.map((one) => `"${one}"`).join(", ")}`;
  if (text !== undefined && !isShortLine(text))
    return '"text" must be one line of up to 200 characters';
  let parsed: ActivityStatus["progress"];
  if (progress !== undefined) {
    if (!isObject(progress)) return '"progress" must be an object';
    const { done, total, unit } = progress;
    if (!isCount(done) || (total !== undefined && !isCount(total)))
      return '"done" and "total" must be whole numbers from 0';
    if (total !== undefined && done > total)
      return '"done" cannot be more than "total"';
    if (unit !== undefined && !isShortLine(unit))
      return '"unit" must be one line of up to 200 characters';
    parsed = {
      done,
      ...(total !== undefined && { total }),
      ...(unit !== undefined && { unit }),
    };
  }
  if (!Array.isArray(fields) || fields.length > maximumFields)
    return `"fields" must be a list of up to ${maximumFields}`;
  const entries: { label: string; value: string }[] = [];
  for (const field of fields) {
    if (
      !isObject(field) ||
      !isShortLine(field["label"]) ||
      !isShortLine(field["value"])
    )
      return 'a field must have a "label" and a "value" of one line and up to 200 characters';
    entries.push({ label: field["label"], value: field["value"] });
  }
  const status = {
    title,
    state: known,
    ...(parsed !== undefined && { progress: parsed }),
    ...(entries.length > 0 && { fields: entries }),
    ...(text !== undefined && { text }),
  };
  return (jsonBytes(status) ?? Infinity) > maximumStatusBytes
    ? `"status" must have at most ${maximumStatusBytes} UTF-8 bytes`
    : status;
}

/** A client that carries out activities. */
export interface ActivityOwner {
  readonly origin: ClientOrigin | undefined;
  /** Send it soon, without waiting for the client to read it. */
  notify(message: Message): void;
}

export interface RunningActivity {
  readonly activity: number;
  readonly client: ClientOrigin;
  readonly type: string;
  readonly causedBy?: number;
  readonly status: ActivityStatus;
  /** Someone has asked its owner to stop. */
  readonly stopping?: true;
}

interface Open {
  readonly owner: ActivityOwner;
  /** The owner as it was called last, since it is gone when it has left. */
  client: ClientOrigin;
  readonly type: string;
  readonly causedBy?: number;
  status: ActivityStatus;
  isStopping: boolean;
  /** Updates since the timer was started, if it runs. */
  updates: number;
  stopTimer: () => void;
}

/** What the owner says of the end, besides the outcome. */
export type ActivityEnd = Pick<
  Extract<ActivityEvent, { kind: "activity-ended" }>,
  "causedBy" | "summary" | "reason" | "data"
>;

/**
 * The activities that are running. Each belongs to the client that started it
 * and ends exactly once, at the latest when that client leaves. All that
 * happens to one is recorded, and clients read it from there.
 */
export class Activities {
  readonly #open = new Map<number, Open>();
  readonly #clock: Clock;
  readonly #record: (event: ActivityEvent) => number;

  constructor(clock: Clock, record: (event: ActivityEvent) => number) {
    this.#clock = clock;
    this.#record = record;
  }

  /** What is running now, the oldest first. */
  list(): RunningActivity[] {
    return [...this.#open].map(
      ([activity, { client, type, causedBy, status, isStopping }]) => ({
        activity,
        client,
        type,
        ...(causedBy !== undefined && { causedBy }),
        status,
        ...(isStopping && { stopping: true }),
      }),
    );
  }

  /** Returns the number of the activity, or undefined if it is one too many. */
  start(
    owner: ActivityOwner,
    client: ClientOrigin,
    content: Pick<Open, "type" | "causedBy" | "status">,
  ): number | undefined {
    const own = [...this.#open.values()].filter((open) => open.owner === owner);
    if (own.length >= maximumActivities) return undefined;
    const activity = this.#record({ kind: "activity", client, ...content });
    this.#open.set(activity, {
      owner,
      client,
      ...content,
      isStopping: false,
      updates: 0,
      stopTimer: () => undefined,
    });
    return activity;
  }

  update(
    owner: ActivityOwner,
    activity: number,
    status: ActivityStatus,
  ): "updated" | "unknown" | "too-many" {
    const open = this.#ownedBy(owner, activity);
    if (open === undefined) return "unknown";
    if (open.updates >= maximumUpdates) return "too-many";
    if (open.updates++ === 0)
      open.stopTimer = this.#clock.schedule(1_000, () => {
        open.updates = 0;
      });
    open.status = status;
    const { client } = open;
    this.#record({ kind: "activity-updated", client, activity, status });
    return "updated";
  }

  /** Returns false if the client has no such activity running. */
  end(
    owner: ActivityOwner,
    activity: number,
    outcome: Exclude<ActivityOutcome, "client-left">,
    said: ActivityEnd,
  ): boolean {
    if (this.#ownedBy(owner, activity) === undefined) return false;
    this.#end(activity, outcome, said);
    return true;
  }

  /**
   * Ask the owner to stop. It decides how, and ends the activity itself. The
   * first request is passed on, since the owner knows from then on. Returns
   * false if no such activity is running.
   */
  requestStop(
    client: ClientOrigin,
    activity: number,
    reason?: string,
  ): boolean {
    const open = this.#open.get(activity);
    if (open === undefined) return false;
    if (open.isStopping) return true;
    open.isStopping = true;
    const content = { activity, ...(reason !== undefined && { reason }) };
    const seq = this.#record({ kind: "activity-stop", client, ...content });
    open.owner.notify({ type: "activity-stop", seq, client, ...content });
    return true;
  }

  /** End what a client that leaves was doing. */
  leave(owner: ActivityOwner): void {
    for (const activity of [...this.#open.keys()])
      if (this.#ownedBy(owner, activity) !== undefined)
        this.#end(activity, "client-left");
  }

  #ownedBy(owner: ActivityOwner, activity: number): Open | undefined {
    const open = this.#open.get(activity);
    if (open?.owner !== owner) return undefined;
    open.client = owner.origin ?? open.client;
    return open;
  }

  #end(
    activity: number,
    outcome: ActivityOutcome,
    said: ActivityEnd = {},
  ): void {
    const open = this.#open.get(activity);
    if (open === undefined) return;
    this.#open.delete(activity);
    open.stopTimer();
    const { client, status } = open;
    this.#record({
      kind: "activity-ended",
      client,
      activity,
      title: status.title,
      outcome,
      ...said,
    });
  }
}
