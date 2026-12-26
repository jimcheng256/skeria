/** Time as the kernel sees it. Tests supply a clock they advance by hand. */
export interface Clock {
  /** Elapsed milliseconds for deadlines, including delayed callbacks. */
  readonly now?: number;
  /** Run the callback once after the delay. The result cancels it. */
  schedule(milliseconds: number, callback: () => void): () => void;
}

export const systemClock: Clock = {
  get now() {
    return Date.now();
  },
  schedule(milliseconds, callback) {
    const timer = setTimeout(callback, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};
