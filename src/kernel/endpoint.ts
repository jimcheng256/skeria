import type { Locations } from "../runtime/locations.ts";

/** macOS allows 104 bytes for a socket path, with a final zero byte. */
const maximumSocketPathBytes = 103;

const validName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** Whether this can be the name of a session, wherever its files are. */
export const isValidName = (name: string): boolean => validName.test(name);

export const nameRule =
  "Use up to 32 letters, digits, dots, dashes and underscores, starting with a letter or digit";

/** The files of the kernel with this name, whether or not it is running. */
export interface Endpoint {
  readonly socket: string;
  readonly lock: string;
  readonly log: string;
}

export function endpointFor(name: string, locations: Locations): Endpoint {
  if (!validName.test(name))
    throw new RangeError(`"${name}" cannot be a name. ${nameRule}`);
  const socket = `${locations.runtime}/${name}.sock`;
  const { length } = new TextEncoder().encode(socket);
  if (length > maximumSocketPathBytes)
    throw new RangeError(
      `the socket path is ${length} bytes, and macOS allows ${maximumSocketPathBytes}: ${socket}. Use a shorter name or XDG_RUNTIME_DIR`,
    );
  return {
    socket,
    lock: `${locations.runtime}/${name}.lock`,
    log: `${locations.logs}/${name}.log`,
  };
}
