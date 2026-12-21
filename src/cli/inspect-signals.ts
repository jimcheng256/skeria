import type { SessionEvent } from "../session/event.ts";

const inventoryLimit = 128;
const exampleLimit = 10;
const encoder = new TextEncoder();

function tally<Entry>(
  inventory: Map<string, Entry>,
  key: string,
  create: () => Entry,
): Entry | undefined {
  const found = inventory.get(key);
  if (found !== undefined) return found;
  if (inventory.size >= inventoryLimit) return undefined;
  const entry = create();
  inventory.set(key, entry);
  return entry;
}

interface Bucket {
  second: number;
  firstSeq: number;
  lines: number;
  textBytes: number;
}

export class InspectionSignals {
  readonly #options = new Map<
    string,
    {
      side: string;
      option: number;
      enabled: number;
      disabled: number;
      last: { seq: number; enabled: boolean };
    }
  >();
  readonly #gmcp = new Map<
    string,
    {
      direction: string;
      package: string;
      count: number;
      dataBytes: number;
      withoutData: number;
      echoOmitted: number;
      firstSeq: number;
    }
  >();
  readonly #clients = new Map<
    string,
    {
      number: number;
      events: number;
      firstSeq: number;
      lastSeq: number;
    }
  >();
  readonly #telnet = {
    optionTransitions: [] as {
      seq: number;
      side: string;
      option: number;
      enabled: boolean;
    }[],
    omittedOptionTransitions: 0,
    omittedOptionEvents: 0,
    charsets: [] as { seq: number; charset: string }[],
    omittedCharsets: 0,
    windows: [] as {
      seq: number;
      columns: number;
      rows: number;
      lent: boolean;
    }[],
    omittedWindows: 0,
  };
  readonly #gmcpTotals = { sent: 0, received: 0, omittedInventoryEvents: 0 };
  readonly #clientTotals = {
    attributed: 0,
    unattributed: 0,
    omittedInventoryEvents: 0,
    acquisitions: 0,
    takeovers: 0,
    releases: 0,
  };
  readonly #commands = {
    queued: 0,
    echoOmitted: 0,
    writeFailures: 0,
    earlierLines: 0,
    earlierLineExamples: [] as { lineSeq: number; inputSeq: number }[],
  };
  #lastInput: { time: number; seq: number; generation: number } | undefined;
  #bucket: Bucket | undefined;
  #peakLines: Bucket | undefined;
  #peakBytes: Bucket | undefined;
  #countedLines = 0;
  #lateLines = 0;
  #invalidTimes = 0;

  gap(): void {
    this.#lastInput = undefined;
  }

  event(event: SessionEvent, textBytes: number | undefined): void {
    const { seq } = event;
    if (
      event.client &&
      Number.isSafeInteger(event.client.number) &&
      event.client.number > 0
    ) {
      this.#clientTotals.attributed++;
      const number = event.client.number;
      const item = tally(this.#clients, String(number), () => ({
        number,
        events: 0,
        firstSeq: seq,
        lastSeq: seq,
      }));
      if (item) {
        item.events++;
        item.lastSeq = seq;
      } else this.#clientTotals.omittedInventoryEvents++;
    } else if (
      event.kind === "client" ||
      event.kind === "control" ||
      event.kind === "input" ||
      (event.kind === "gmcp" && event.grant !== undefined) ||
      (event.kind === "line" && event.ending === "committed")
    ) {
      this.#clientTotals.unattributed++;
    }

    switch (event.kind) {
      case "option": {
        const { option, enabled } = event;
        const side: unknown = event.side;
        if (
          (side !== "remote" && side !== "local") ||
          !Number.isInteger(option) ||
          option < 0 ||
          option > 255 ||
          typeof enabled !== "boolean"
        )
          break;
        const item = tally(this.#options, `${side}/${option}`, () => ({
          side,
          option,
          enabled: 0,
          disabled: 0,
          last: { seq, enabled },
        }));
        if (item) {
          item[enabled ? "enabled" : "disabled"]++;
          item.last = { seq, enabled };
        } else this.#telnet.omittedOptionEvents++;
        if (this.#telnet.optionTransitions.length < exampleLimit)
          this.#telnet.optionTransitions.push({ seq, side, option, enabled });
        else this.#telnet.omittedOptionTransitions++;
        break;
      }
      case "charset": {
        const charset: unknown = event.charset;
        if (charset !== "UTF-8" && charset !== "US-ASCII") break;
        if (this.#telnet.charsets.length < exampleLimit)
          this.#telnet.charsets.push({ seq, charset });
        else this.#telnet.omittedCharsets++;
        break;
      }
      case "window":
        if (
          !Number.isSafeInteger(event.columns) ||
          !Number.isSafeInteger(event.rows) ||
          typeof event.lent !== "boolean"
        )
          break;
        if (this.#telnet.windows.length < exampleLimit)
          this.#telnet.windows.push({
            seq,
            columns: event.columns,
            rows: event.rows,
            lent: event.lent,
          });
        else this.#telnet.omittedWindows++;
        break;
      case "gmcp": {
        const direction: unknown = event.direction;
        if (direction !== "sent" && direction !== "received") break;
        this.#gmcpTotals[direction]++;
        if (typeof event.package !== "string" || event.package.length > 256) {
          this.#gmcpTotals.omittedInventoryEvents++;
          break;
        }
        const item = tally(this.#gmcp, `${direction}/${event.package}`, () => ({
          direction,
          package: event.package,
          count: 0,
          dataBytes: 0,
          withoutData: 0,
          echoOmitted: 0,
          firstSeq: seq,
        }));
        if (!item) {
          this.#gmcpTotals.omittedInventoryEvents++;
          break;
        }
        item.count++;
        if (typeof event.data === "string")
          item.dataBytes += encoder.encode(event.data).length;
        else item.withoutData++;
        if (event.omitted === "echo") item.echoOmitted++;
        break;
      }
      case "control":
        if (event.state === "released") this.#clientTotals.releases++;
        if (event.state === "acquired") {
          this.#clientTotals.acquisitions++;
          if (event.takeover) this.#clientTotals.takeovers++;
        }
        break;
      case "input":
        this.#commands.queued++;
        if ("omitted" in event) this.#commands.echoOmitted++;
        this.#lastInput = {
          seq,
          time: Date.parse(event.time),
          generation: event.generation,
        };
        break;
      case "input-failed":
        this.#commands.writeFailures++;
        break;
      case "connection":
        this.#lastInput = undefined;
        break;
      case "line":
        this.#line(event, textBytes);
        break;
    }
  }

  #line(event: SessionEvent, textBytes: number | undefined): void {
    const time = Date.parse(event.time);
    const input = this.#lastInput;
    // Only the first finished line after an input can contain its earlier tail.
    this.#lastInput = undefined;
    if (input && input.generation === event.generation && time < input.time) {
      this.#commands.earlierLines++;
      if (this.#commands.earlierLineExamples.length < exampleLimit)
        this.#commands.earlierLineExamples.push({
          lineSeq: event.seq,
          inputSeq: input.seq,
        });
    }
    if (textBytes === undefined) return;
    if (!Number.isFinite(time)) {
      this.#invalidTimes++;
      return;
    }
    const second = Math.floor(time / 1_000);
    if (this.#bucket && second < this.#bucket.second) {
      this.#lateLines++;
      return;
    }
    if (this.#bucket?.second !== second) {
      this.#finishBucket();
      this.#bucket = { second, firstSeq: event.seq, lines: 0, textBytes: 0 };
    }
    this.#countedLines++;
    this.#bucket.lines++;
    this.#bucket.textBytes += textBytes;
  }

  #finishBucket(): void {
    const bucket = this.#bucket;
    if (!bucket) return;
    if (!this.#peakLines || bucket.lines > this.#peakLines.lines)
      this.#peakLines = bucket;
    if (!this.#peakBytes || bucket.textBytes > this.#peakBytes.textBytes)
      this.#peakBytes = bucket;
  }

  report() {
    this.#finishBucket();
    return {
      telnet: { ...this.#telnet, options: [...this.#options.values()] },
      gmcp: { ...this.#gmcpTotals, packages: [...this.#gmcp.values()] },
      clients: { ...this.#clientTotals, origins: [...this.#clients.values()] },
      commands: this.#commands,
      workload: {
        countedLines: this.#countedLines,
        lateLines: this.#lateLines,
        invalidTimes: this.#invalidTimes,
        peakLines: this.#peakLines ?? null,
        peakBytes: this.#peakBytes ?? null,
      },
    };
  }
}
