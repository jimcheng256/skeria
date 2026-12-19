import type { TelnetOption } from "./option.ts";

const twoBytes = (size: number) => [(size >> 8) & 255, size & 255];

/** RFC 1073. The size is sent once, when the option is turned on. */
export const windowSize: TelnetOption = {
  code: 31,
  accepts: ["local"],
  asks: "local",
  open: (channel, { columns, rows }) => ({
    changed: (_side, enabled) => {
      if (enabled) channel.send([...twoBytes(columns), ...twoBytes(rows)]);
    },
  }),
};
