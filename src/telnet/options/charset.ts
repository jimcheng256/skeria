import type { TelnetOption } from "./option.ts";
import type { Charset } from "./reports.ts";

const REQUEST = 1;
const ACCEPTED = 2;
const REJECTED = 3;

/** In order of preference. The rest are other names for US-ASCII. */
const supported: readonly (readonly [name: string, Charset])[] = [
  ["utf-8", "UTF-8"],
  ["utf8", "UTF-8"],
  ["us-ascii", "US-ASCII"],
  ["ascii", "US-ASCII"],
  ["ansi_x3.4-1968", "US-ASCII"],
];

const tableMarker = "[TTABLE]";

/** One character for each byte, so positions in the text are byte positions. */
function bytesAsText(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

/** The names in a request, as the server spelled them. */
function namesIn(request: string): string[] {
  // A server that offers translation tables says so first, with a version byte.
  const list = request.startsWith(tableMarker)
    ? request.slice(tableMarker.length + 1)
    : request;
  // The first character is the separator, which the server chooses.
  return list.slice(1).split(list.charAt(0));
}

function choose(names: readonly string[]) {
  for (const [known, charset] of supported) {
    const name = names.find((offered) => offered.toLowerCase() === known);
    if (name !== undefined) return { name, charset };
  }
  return undefined;
}

/** What Skeria asks for, best first. */
const wanted: readonly Charset[] = ["UTF-8", "US-ASCII"];

/**
 * RFC 2066. Skeria makes a request of its own if the server agrees to hear one,
 * and answers the server's. Text is always decoded as UTF-8, which includes
 * US-ASCII.
 */
export const charset: TelnetOption = {
  code: 42,
  accepts: ["local", "remote"],
  asks: "local",
  open: (channel) => {
    let current: Charset | undefined;
    let isWaiting = false;
    const agree = (agreed: Charset) => {
      if (agreed === current) return;
      current = agreed;
      channel.report({ kind: "charset", charset: agreed });
    };
    const answered = (payload: Uint8Array): boolean => {
      if (!isWaiting) return false;
      if (payload[0] === REJECTED) {
        isWaiting = false;
        return true;
      }
      const name = bytesAsText(payload.subarray(1)).toUpperCase();
      const agreed = wanted.find((it) => it === name);
      if (payload[0] !== ACCEPTED || agreed === undefined) return false;
      isWaiting = false;
      agree(agreed);
      return true;
    };
    return {
      changed: (side, enabled) => {
        if (side !== "local") return;
        isWaiting = enabled;
        if (!enabled) return;
        const list = wanted.map((name) => `;${name}`).join("");
        channel.send([REQUEST, ...new TextEncoder().encode(list)]);
      },
      receive: (payload) => {
        if (payload[0] !== REQUEST) {
          if (!answered(payload))
            channel.diagnostic("ignored an unexpected character set message");
          return;
        }
        const choice = choose(namesIn(bytesAsText(payload.subarray(1))));
        if (choice === undefined) {
          channel.send([REJECTED]);
          return;
        }
        // The name is repeated exactly. It matched, so it is plain ASCII.
        channel.send([ACCEPTED, ...new TextEncoder().encode(choice.name)]);
        agree(choice.charset);
      },
    };
  },
};
