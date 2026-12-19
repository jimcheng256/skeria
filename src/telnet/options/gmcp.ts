import { Utf8Filter } from "../utf8.ts";
import type { TelnetOption } from "./option.ts";

export const GMCP = 201;

/** Join a package and its data, which the kernel does not look into. */
export function gmcpPayload(name: string, data?: string): number[] {
  // eslint-disable-next-line no-control-regex
  if (!/^[^\u0000-\u0020\u007f]+$/.test(name))
    throw new RangeError("a package needs a name without spaces");
  const text = data === undefined ? name : `${name} ${data}`;
  return [...new TextEncoder().encode(text)];
}

/**
 * The Generic MUD Communication Protocol: named messages beside the text,
 * usually with JSON. Skeria asks for it, introduces itself, names the
 * packages it wants, and passes on whatever the server sends, wanted or not,
 * without interpreting it.
 */
export const gmcp: TelnetOption = {
  code: GMCP,
  accepts: ["remote"],
  asks: "remote",
  // Nothing that a server sends is worth losing, even if it never agreed.
  alwaysListens: true,
  open: (channel, { name, version, gmcpPackages }) => ({
    changed: (_side, enabled) => {
      if (!enabled) return;
      for (const [message, content] of [
        ["Core.Hello", { client: name, version }],
        ["Core.Supports.Set", gmcpPackages],
      ] as const) {
        const data = JSON.stringify(content);
        channel.send(gmcpPayload(message, data));
        channel.report({
          kind: "gmcp",
          direction: "sent",
          package: message,
          data,
        });
      }
    },
    receive: (payload) => {
      const utf8 = new Utf8Filter();
      const text = utf8.push(payload) + utf8.end();
      const space = text.indexOf(" ");
      const name = space === -1 ? text : text.slice(0, space);
      const data = space === -1 ? "" : text.slice(space + 1);
      if (name === "") {
        channel.diagnostic("ignored a GMCP message without a package");
        return;
      }
      channel.report({
        kind: "gmcp",
        direction: "received",
        package: name,
        ...(data !== "" && { data }),
      });
    },
  }),
};
