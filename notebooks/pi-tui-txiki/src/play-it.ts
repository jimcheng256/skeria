/*
 * A running ske session in Pi TUI. It uses only docs/client-protocol.md.
 *
 *     play-it NAME|SOCKET [LAST-EVENTS]
 */
import { dim, openScreen, refuse } from "./screen.ts";
import { matchesKey } from "@earendil-works/pi-tui/dist/keys.js";
import { Client, RequestError, type Message } from "./protocol.ts";
import { Secret } from "./secret.ts";
import { styled, type Span } from "./styled.ts";
import { txiki } from "./txiki-terminal.ts";

/** Telnet's option for who shows what is typed. */
const ECHO = 1;

interface Output {
  readonly text: string;
  readonly spans?: Span[];
}
interface Event extends Output {
  readonly seq: number;
  readonly kind: string;
  readonly omitted?: string;
  readonly state?: string;
  readonly host?: string;
  readonly port?: number;
  readonly side?: string;
  readonly option?: number;
  readonly enabled?: boolean;
  readonly takeover?: boolean;
  readonly outcome?: string;
  readonly message?: string;
}

const [, name, last = "1000"] = txiki.args;
if (name === undefined || !/^\d+$/.test(last))
  await refuse("usage: play-it NAME|SOCKET [LAST-EVENTS]", 64);
const { env } = txiki as unknown as { env: Record<string, string | undefined> };
const folder = env["XDG_RUNTIME_DIR"]?.startsWith("/")
  ? `${env["XDG_RUNTIME_DIR"]}/skeria`
  : env["XDG_STATE_HOME"]?.startsWith("/")
    ? `${env["XDG_STATE_HOME"]}/skeria/run`
    : `${env["HOME"]}/.local/state/skeria/run`;
const path = name?.includes("/") ? name : `${folder}/${name}.sock`;
const client = await Client.open(path).catch(() =>
  refuse(`play-it: nothing answers at ${path}`, 1),
);

let session = "";
let grant: number | undefined;
let isConnected = true;
let isHidden = false;
let hasEnded = false;
let isLeaving = false;
let notice = "";

const screen = await openScreen(
  "play-it",
  ({ scroll }) =>
    [
      session,
      hasEnded || !isConnected
        ? "ended, ctrl+c leaves"
        : grant === undefined
          ? "watching, ctrl+t takes control"
          : "in control",
      ...(scroll.isFollowingEnd ? [] : ["scrolled back"]),
      ...(notice === "" ? [] : [notice]),
    ].join(" · "),
  () => {
    isLeaving = true;
  },
);
const { tui, list, scroll, editor, compose, draw, leave } = screen;
const secret = new Secret(draw);

const say = (text: string) => {
  notice = text;
  draw();
};
const problem = (error: unknown) => {
  say(
    error instanceof RequestError && error.code === "control-held"
      ? "another client has control"
      : error instanceof Error
        ? error.message
        : String(error),
  );
};

/** What an event looks like. Some take no space. */
function show(event: Event): string | undefined {
  const { kind, text } = event;
  switch (kind) {
    case "line":
      return styled(text, event.spans);
    case "input":
      return event.omitted === undefined
        ? `\u001b[1m> ${styled(text)}\u001b[22m`
        : dim("> (hidden)");
    case "input-failed":
      return dim(
        `-- a command was not sent, or may not have been: ${event.outcome}`,
      );
    case "connection":
      return dim(`-- ${event.state}: ${event.host} ${event.port}`);
    case "diagnostic":
      return dim(`-- ${styled(event.message ?? "")}`);
    default:
      return undefined;
  }
}

function hide(isNow: boolean): void {
  if (isNow === isHidden) return;
  isHidden = isNow;
  // What is in the composer stays there until it returns.
  secret.clear();
  compose(isHidden ? secret : editor);
}

function handle(message: Message): void {
  switch (message.type) {
    case "hello":
      session = String(message["name"]);
      break;
    case "status": {
      const { serverEchoes } = message["status"] as { serverEchoes: boolean };
      hide(serverEchoes);
      break;
    }
    case "event": {
      const event = message["event"] as Event;
      const text = show(event);
      // A finished line takes the place of the unfinished one.
      if (event.kind === "line") list.setUnfinished();
      list.add({ seq: event.seq, ...(text === undefined ? {} : { text }) });
      if (message["replay"] === true) break;
      if (event.kind === "connection") isConnected = event.state === "open";
      if (
        event.kind === "option" &&
        event.side === "remote" &&
        event.option === ECHO
      )
        hide(event.enabled === true);
      break;
    }
    case "tail": {
      const { text, spans } = message["tail"] as Output;
      list.setUnfinished(
        text === "" ? undefined : { seq: -1, text: styled(text, spans) },
      );
      break;
    }
    case "gap":
      list.add({
        seq: -1,
        text: dim(
          `-- events ${message["from"]} to ${message["to"]} are missing: ${message["reason"]}`,
        ),
      });
      break;
    case "recording": {
      const { state, lost } = message["recording"] as Record<string, unknown>;
      if (state !== "recording")
        notice = `history is not being saved, ${lost} lost`;
      break;
    }
    case "revoked":
      if (message["grant"] !== grant) break;
      grant = undefined;
      notice =
        message["reason"] === "takeover" ? "another client took control" : "";
      break;
    case "bye":
      hasEnded = true;
      grant = undefined;
      hide(false);
      break;
  }
  draw();
}

async function takeControl(takeover: boolean): Promise<void> {
  try {
    const [answer] = client.ask("acquire", { takeover }, "acquired");
    grant = (await answer)?.["grant"] as number;
    say("");
  } catch (error) {
    problem(error);
  }
}

async function giveControl(): Promise<void> {
  const [answer] = client.ask("release", { grant }, "released");
  grant = undefined;
  draw();
  await answer?.catch(problem);
}

/** Send lines in order. What was not accepted goes back into the composer. */
async function send(lines: string[], canReturn: boolean): Promise<void> {
  for (const [index, text] of lines.entries())
    try {
      const [accepted] = client.ask(
        "send",
        { grant, text },
        "accepted",
        "settled",
      );
      await accepted;
    } catch (error) {
      problem(error);
      if (canReturn && editor.getText() === "")
        editor.setText(lines.slice(index).join("\n"));
      return;
    }
}

editor.onSubmit = (text) => {
  if (text !== "") editor.addToHistory(text);
  scroll.scrollToEnd();
  say("");
  void send(text.split("\n"), true);
};
secret.onSubmit = (text) => {
  scroll.scrollToEnd();
  void send([text], false);
};
tui.addInputListener((key) => {
  const isEmpty = isHidden ? secret.isEmpty : editor.getText() === "";
  if (matchesKey(key, "ctrl+c")) {
    if (isEmpty) leave(0);
    else if (isHidden) secret.clear();
    else editor.setText("");
  } else if (matchesKey(key, "ctrl+d") && isEmpty) leave(0);
  else if (matchesKey(key, "ctrl+t")) {
    if (!hasEnded)
      void (grant === undefined ? takeControl(true) : giveControl());
  } else if (matchesKey(key, "enter") && grant === undefined)
    // Keep what was typed.
    say(
      hasEnded
        ? "nothing was sent"
        : "nothing was sent: ctrl+t takes control first",
    );
  else return;
  draw();
  return { consume: true };
});

tui.start();
client.follow(handle).then(
  () => {
    if (isLeaving) return;
    if (!hasEnded) notice = "the session stopped answering";
    hasEnded = true;
    grant = undefined;
    hide(false);
    draw();
  },
  (error: unknown) => {
    leave(1, `play-it stopped: ${String(error)}`);
  },
);
const kinds = [
  "line",
  "input",
  "input-failed",
  "connection",
  "option",
  "diagnostic",
];
client.ask("subscribe", { last: Number(last), kinds }, "subscribed");
client.ask("status", {}, "status");
await takeControl(false);
