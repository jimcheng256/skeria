import type { TelnetOption } from "./option.ts";

const IS = 0;
const SEND = 1;

/**
 * RFC 1091 with the Mud Terminal Type Standard. Each request gets the next name
 * in the list: the client, the terminal, then its features. Repeating the last
 * one marks the end, and after that the list starts over.
 */
export const terminalType: TelnetOption = {
  code: 24,
  accepts: ["local"],
  asks: "local",
  open: (channel, { name, terminalType, terminalFeatures }) => {
    const features = `MTTS ${terminalFeatures}`;
    const names = [name, terminalType, features, features];
    let next = 0;
    return {
      changed: (_side, enabled) => {
        // Not when it is turned on, because a request can arrive before that.
        if (!enabled) next = 0;
      },
      receive: (payload) => {
        if (payload.length !== 1 || payload[0] !== SEND) {
          channel.diagnostic("ignored a malformed terminal type request");
          return;
        }
        const answer = new TextEncoder().encode(names[next]);
        channel.send([IS, ...answer]);
        next = (next + 1) % names.length;
      },
    };
  },
};
