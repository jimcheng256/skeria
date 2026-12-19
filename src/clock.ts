/** Time as the kernel sees it. Tests supply a clock they advance by hand. */
export interface Clock {
  /** Run the callback once after the delay. The result cancels it. */
  schedule(milliseconds: number, callback: () => void): () => void;
}

export const systemClock: Clock = {
  schedule(milliseconds, callback) {
    const timer = setTimeout(callback, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};
