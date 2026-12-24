import { performance } from 'node:perf_hooks';

export interface ProgressClock {
  monotonicNow(): number;
  setTimer(fn: () => void, ms: number): { clear(): void; unref?(): void };
}

const systemClock: ProgressClock = {
  monotonicNow: () => performance.now(),
  setTimer(fn, ms) {
    const timer = setTimeout(fn, ms);
    return { clear: () => clearTimeout(timer), unref: () => timer.unref() };
  },
};

export type ProgressWaitOutcome<T> = { settled: true; value: T } | { settled: false; quietMs: number };

/** Something a waiter can watch: work calls `advance()` whenever it moves forward. */
export interface ProgressSignal {
  advance(): void;
  subscribe(listener: () => void): () => void;
}

export function createProgressSignal(): ProgressSignal {
  const listeners = new Set<() => void>();
  return {
    advance: () => { for (const listener of listeners) listener(); },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export interface ProgressWaitOptions {
  /** How long the work may go without advancing before the wait gives up. */
  allowedQuietMs: number;
  progress?: ProgressSignal;
  /**
   * Leave time this process spent frozen (a check arriving late) out of the
   * quiet time, so a starved process is not mistaken for stuck work. Turn it
   * off when the bound is a wall-clock fact, such as a lease's expiry.
   */
  excludeFrozenTime?: boolean;
  /** Time in which this is true does not count as quiet: the work is held up on purpose. */
  heldUp?: () => boolean;
  clock?: ProgressClock;
}

/**
 * Waits for `work` while it keeps advancing and gives up once it has been quiet
 * for `allowedQuietMs`. A rejection of `work` passes through unchanged.
 */
export async function waitWhileProgressing<T>(
  work: Promise<T>,
  options: ProgressWaitOptions,
): Promise<ProgressWaitOutcome<T>> {
  const clock = options.clock ?? systemClock;
  const excludeFrozenTime = options.excludeFrozenTime ?? true;
  const tickMs = Math.max(1, Math.min(1_000, Math.floor(options.allowedQuietMs / 4)));
  let lastAdvance = clock.monotonicNow();
  let lastTick = lastAdvance;
  let frozenMs = 0;
  let timer: { clear(): void; unref?(): void } | undefined;
  let giveUp!: (outcome: ProgressWaitOutcome<T>) => void;
  const quiet = new Promise<ProgressWaitOutcome<T>>(resolve => { giveUp = resolve; });
  const check = () => {
    const now = clock.monotonicNow();
    if (excludeFrozenTime) frozenMs += Math.max(0, now - lastTick - tickMs);
    lastTick = now;
    if (options.heldUp?.()) lastAdvance = now;
    const quietMs = now - lastAdvance - frozenMs;
    if (quietMs > options.allowedQuietMs) {
      giveUp({ settled: false, quietMs });
      return;
    }
    timer = clock.setTimer(check, tickMs); timer.unref?.();
  };
  timer = clock.setTimer(check, tickMs); timer.unref?.();
  const unsubscribe = options.progress?.subscribe(() => {
    lastAdvance = clock.monotonicNow();
    frozenMs = 0;
  });
  try {
    return await Promise.race([work.then(value => ({ settled: true as const, value })), quiet]);
  } finally {
    timer?.clear();
    unsubscribe?.();
  }
}
