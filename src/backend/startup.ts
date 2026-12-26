import { createLogger } from '@/utils/logger';

const log = createLogger('backend/startup');
const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;

export function startupRetryDelay(failures: number): number {
  return Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

export async function untilItWorks(step: string, run: () => Promise<void>): Promise<void> {
  for (let failures = 1; ; failures += 1) {
    try {
      await run();
      return;
    } catch (error) {
      const wait = startupRetryDelay(failures);
      log.error(`Server startup: ${step} failed (attempt ${failures}); trying again in ${wait / 1000} s`, error);
      await new Promise(resolve => { setTimeout(resolve, wait).unref?.(); });
    }
  }
}
