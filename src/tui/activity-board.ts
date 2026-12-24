/* What the clients of a session are doing, pinned below its output. */
import {
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui/dist/utils.js";
import type { RunningActivity } from "../service/activities.ts";
import type { ActivityStatus, SessionEvent } from "../session/event.ts";
import { bold, dim } from "./styles.ts";

/** Below this, rows are too scarce for more than one. */
const smallScreen = 16;

const colors = { running: 36, waiting: 33, paused: 90, attention: 91 };
/** So that nothing depends on color alone. */
const marks = { running: "", waiting: "? ", paused: "‖ ", attention: "! " };

function countOf({ progress }: ActivityStatus): string {
  if (progress === undefined) return "";
  const { done, total, unit } = progress;
  return [`${done}`, total === undefined ? "" : `of ${total}`, unit ?? ""]
    .filter((part) => part !== "")
    .join(" ");
}

/** Two parts at the edges, or only the left one if there is no room. */
function spread(left: string, right: string, width: number): string {
  const gap = width - visibleWidth(left) - visibleWidth(right);
  return right === "" || gap < 2
    ? truncateToWidth(left, width)
    : left + " ".repeat(gap) + right;
}

export class ActivityBoard {
  readonly #color: boolean;
  /** The one whose state changed last is at the end, and shown in full. */
  #running: RunningActivity[] = [];
  /** The most rows that each has had. They stay, so that the output does. */
  readonly #rows = new Map<number, number>();

  constructor(color: boolean) {
    this.#color = color;
  }

  get running(): readonly RunningActivity[] {
    return this.#running;
  }

  /** Begin again with what is running now. */
  reset(running: readonly RunningActivity[] = []): void {
    this.#rows.clear();
    this.#running = [...running];
    for (const { activity, status } of running) this.#keep(activity, status);
  }

  /** Events about anything else, or about what is not running, do nothing. */
  observe(event: SessionEvent): void {
    if (event.kind === "activity") {
      const { seq, client, type, status } = event;
      this.#remove(seq);
      this.#running.push({
        activity: seq,
        client,
        type,
        ...(event.causedBy !== undefined && { causedBy: event.causedBy }),
        status,
      });
      this.#keep(seq, status);
    } else if (event.kind === "activity-updated") {
      const { activity, client, status } = event;
      const old = this.#running.find((one) => one.activity === activity);
      if (old === undefined) return;
      const updated = { ...old, client, status };
      if (old.status.state === status.state)
        this.#running = this.#running.map((one) =>
          one === old ? updated : one,
        );
      else {
        this.#running = this.#running.filter((one) => one !== old);
        this.#running.push(updated);
      }
      this.#keep(activity, status);
    } else if (event.kind === "activity-stop")
      this.#running = this.#running.map((one) =>
        one.activity === event.activity ? { ...one, stopping: true } : one,
      );
    else if (event.kind === "activity-ended") this.#remove(event.activity);
  }

  #remove(activity: number): void {
    this.#running = this.#running.filter((one) => one.activity !== activity);
    this.#rows.delete(activity);
  }

  #keep(activity: number, { progress, fields, text }: ActivityStatus): void {
    const hasFacts = progress !== undefined || fields !== undefined;
    const rows = 1 + Number(hasFacts) + Number(text !== undefined);
    this.#rows.set(activity, Math.max(rows, this.#rows.get(activity) ?? 0));
  }

  /** At most four rows, or one on a small screen. */
  draw(width: number, screenRows: number): string[] {
    const latest = this.#running.at(-1);
    if (latest === undefined) return [];
    const others = this.#running.slice(0, -1);
    const [other] = others;
    if (screenRows < smallScreen) {
      const more = others.length === 0 ? "" : `${others.length} more`;
      const room = more === "" ? width : width - more.length - 2;
      return [spread(this.#row(latest, room), dim(more), width)];
    }
    const above =
      other === undefined
        ? []
        : [
            others.length === 1
              ? this.#row(other, width)
              : truncateToWidth(dim(`▪ ${others.length} more running`), width),
          ];
    return [...above, ...this.#whole(latest, width)];
  }

  #paint({ state }: ActivityStatus, text: string): string {
    if (!this.#color || text === "") return text;
    return `\u001b[${colors[state]}m${text}\u001b[39m`;
  }

  #row({ status, stopping }: RunningActivity, width: number): string {
    const { state, title, text = "" } = status;
    const parts = [
      this.#paint(status, `▪ ${marks[state]}${title}`),
      countOf(status),
      stopping === true ? "stopping" : "",
      state === "running" ? "" : text,
    ];
    const row = parts.filter((part) => part !== "").join(" · ");
    return truncateToWidth(row, width);
  }

  #whole(running: RunningActivity, width: number): string[] {
    const { activity, client, status, stopping } = running;
    const { state, title, fields = [], text } = status;
    const owner = client.name ?? `client ${client.number}`;
    const label = stopping === true ? `stopping · ${owner}` : owner;
    const facts = [
      countOf(status),
      ...fields.map(({ label, value }) => `${dim(label)} ${value}`),
    ].filter((part) => part !== "");
    const inner = Math.max(1, width - 2);
    const rows = [
      spread(
        this.#paint(status, marks[state]) + bold(title),
        dim(label),
        inner,
      ),
    ];
    if (facts.length > 0)
      rows.push(truncateToWidth(facts.join(dim(" · ")), inner));
    if (text !== undefined) {
      const shown = state === "running" ? text : this.#paint(status, text);
      rows.push(truncateToWidth(shown, inner));
    }
    while (rows.length < (this.#rows.get(activity) ?? 0)) rows.push("");
    const bar = this.#paint(status, "▌");
    return rows.map((row) => truncateToWidth(`${bar} ${row}`, width));
  }
}
