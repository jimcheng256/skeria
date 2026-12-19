/** The smallest runner that names each case. `tjs test` runs each file. */
const cases: { name: string; run: () => void | Promise<void> }[] = [];

export function test(name: string, run: () => void | Promise<void>): void {
  cases.push({ name, run });
}

export function equal(actual: unknown, expected: unknown, what = ""): void {
  const [got, wanted] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (got !== wanted)
    throw new Error(`${what}\n  wanted ${wanted}\n  got    ${got}`);
}

export async function within<T>(
  promise: Promise<T>,
  what: string,
  milliseconds = 2_000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out: ${what}`));
    }, milliseconds);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runSuite(): Promise<never> {
  let failures = 0;
  for (const { name, run } of cases) {
    try {
      // The timer also keeps the process alive. Without it, txiki.js exits with
      // status 0 when a case waits for something that never happens.
      await within(Promise.resolve(run()), "the whole case", 20_000);
    } catch (error) {
      failures++;
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`not ok - ${name}: ${reason}`);
    }
  }
  if (cases.length === 0) console.error("no cases ran");
  tjs.exit(failures === 0 && cases.length > 0 ? 0 : 1);
}
