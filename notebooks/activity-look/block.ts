/* The pinned block of activities, drawn from plain states. A sketch. */
import {
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui/dist/utils.js";

export interface Activity {
  readonly id: number;
  readonly client: string;
  readonly title: string;
  readonly state: "running" | "waiting" | "paused" | "attention";
  readonly progress?: { done: number; total?: number; unit: string };
  readonly fields: readonly { label: string; value: string }[];
  readonly text?: string;
}

export const looks = ["frame", "bar", "gauge"] as const;
export type Look = (typeof looks)[number];

const sgr = (on: string, off: string) => (text: string) =>
  `\u001b[${on}m${text}\u001b[${off}m`;
export const dim = sgr("2", "22");
const bold = sgr("1", "22");
const colors = {
  running: sgr("36", "39"),
  waiting: sgr("33", "39"),
  paused: sgr("90", "39"),
  attention: sgr("91", "39"),
};
// Not by color alone.
const marks = { running: "", waiting: "? ", paused: "‖ ", attention: "! " };

const countOf = ({ progress }: Activity) =>
  progress === undefined
    ? ""
    : progress.total === undefined
      ? `${progress.done} ${progress.unit}`
      : `${progress.done} of ${progress.total} ${progress.unit}`;

function gauge({ progress }: Activity, width: number): string {
  if (progress?.total === undefined || progress.total === 0) return "";
  const full = Math.round((progress.done / progress.total) * width);
  return "━".repeat(full) + dim("─".repeat(width - full));
}

/** The left part, and the right part if there is room for both. */
function spread(left: string, right: string, width: number): string {
  const room = width - visibleWidth(right) - 2;
  if (room < visibleWidth(left)) return truncateToWidth(left, width);
  return (
    left + " ".repeat(width - visibleWidth(left) - visibleWidth(right)) + right
  );
}

function oneRow(activity: Activity, width: number): string {
  const { state, title, text } = activity;
  const color = colors[state];
  const said = state === "running" ? "" : (text ?? "");
  const rest = [countOf(activity), said].filter((part) => part !== "");
  const row = [color(marks[state] + title), ...rest].join(" · ");
  return truncateToWidth(`${color("▪")} ${row}`, width);
}

function open(activity: Activity, width: number, look: Look): string[] {
  const { state, title, client, fields, text = "" } = activity;
  const color = colors[state];
  const inner = width - 2;
  const facts = [
    look === "gauge" ? "" : countOf(activity),
    ...fields.map(({ label, value }) => `${dim(label)} ${value}`),
  ].filter((part) => part !== "");
  const middle =
    look === "gauge"
      ? [`${color(gauge(activity, 16))} ${countOf(activity)}`, ...facts]
      : facts;
  const rows = [
    spread(color(marks[state]) + bold(title), dim(client), inner),
    truncateToWidth(middle.join(dim(" · ")), inner),
    truncateToWidth(state === "running" ? text : color(text), inner),
  ];
  const edges = look === "frame" ? ["╭", "│", "╰"] : ["▌", "▌", "▌"];
  return rows.map((row, index) => `${color(edges[index] ?? "")} ${row}`);
}

/** The last one is open. The others take a row each, as far as there is room. */
export function drawBlock(
  activities: readonly Activity[],
  width: number,
  screenRows: number,
  look: Look,
): string[] {
  const latest = activities.at(-1);
  if (latest === undefined) return [];
  if (screenRows < 16) {
    const more = activities.length - 1;
    const count = more === 0 ? "" : dim(`${more} more`);
    return [spread(oneRow(latest, width - 8), count, width)];
  }
  const others = activities.slice(0, -1);
  const room = Math.min(4, Math.floor(screenRows / 4)) - 3;
  const shown = others.length <= room ? others : others.slice(0, room - 1);
  const hidden = others.length - shown.length;
  return [
    ...shown.map((activity) => oneRow(activity, width)),
    ...(hidden > 0 ? [dim(`  ${hidden} more running`)] : []),
    ...open(latest, width, look),
  ];
}
