import { setTimeout } from 'node:timers/promises';

/** Work goes on for so long before other work gets its turn, which so never waits longer than this and one step. */
export const WORK_MS = 10;

/** For work nobody waits for: call it after each step. A rest as long as the work before it leaves half of the time to everything else. */
export function inBackground(): () => Promise<void> {
  let from = performance.now();
  return async () => {
    const worked = performance.now() - from;
    if (worked < WORK_MS) return;
    await setTimeout(worked);
    from = performance.now();
  };
}
