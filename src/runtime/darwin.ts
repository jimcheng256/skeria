import { dlopen, errno, strerror } from "tjs:ffi";

/**
 * macOS calls that txiki.js does not expose. Every function bound here has a
 * fixed argument list: variadic ones such as open() and fcntl() use a different
 * calling convention on Apple silicon. creat() stands in for open().
 */
const { symbols: libc } = dlopen("/usr/lib/libSystem.B.dylib", {
  close: { args: ["i32"], returns: "i32" },
  creat: { args: ["string", "u16"], returns: "i32" },
  flock: { args: ["i32", "i32"], returns: "i32" },
  setsid: { args: [], returns: "i32" },
  umask: { args: ["u16"], returns: "u16" },
});

const LOCK_EX = 2;
const LOCK_NB = 4;
const EWOULDBLOCK = 35;

function systemError(call: string): Error {
  return new Error(`${call} failed: ${strerror(errno())}`);
}

/** Leave the terminal's session, so closing the terminal sends no SIGHUP. */
export function startNewSession(): void {
  if (libc.setsid() === -1) throw systemError("setsid");
}

/** Set the permission bits removed from every file and socket created later. */
export function setUmask(mask: number): void {
  libc.umask(mask);
}

export interface FileLock {
  /** Does nothing after the first time. */
  release(): void;
}

/**
 * Take an exclusive lock, or return undefined if another process holds it. The
 * kernel drops the lock when this process ends, so a crash cannot leave it
 * held. The file stays behind: unlinking it would let two processes lock
 * different files at the same path.
 */
export function tryLockFile(path: string): FileLock | undefined {
  const descriptor = libc.creat(path, 0o600);
  if (descriptor === -1) throw systemError(`creating ${path}`);
  if (libc.flock(descriptor, LOCK_EX | LOCK_NB) === -1) {
    const held = errno() === EWOULDBLOCK;
    const error = systemError(`locking ${path}`);
    libc.close(descriptor);
    if (held) return undefined;
    throw error;
  }
  let isHeld = true;
  return {
    release: () => {
      // Closing it twice could close another file that got the same number.
      if (isHeld) libc.close(descriptor);
      isHeld = false;
    },
  };
}
