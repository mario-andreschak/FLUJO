import type { Page } from '@playwright/test';

interface TraceEvent {
  name: string;
  pid: number;
  tid: number;
  ts: number;
  tdur?: number;
}

/**
 * How long the page worked without a break while something happened in it, in milliseconds, longest first. This is the
 * time the page itself needed the processor: the time on the clock would count other programs on a busy computer too.
 * No step of Playwright falls into it, because Playwright copies the whole page before and after each of its steps.
 */
export async function workWithoutBreak(page: Page, happens: string | (() => unknown)): Promise<number[]> {
  const browser = page.context().browser()!;
  await browser.startTracing(page, { categories: ['-*', 'toplevel', 'blink.user_timing'] });
  await page.evaluate(`(async () => {
    performance.mark('work begins');
    await (${happens})();
    performance.mark('work ends');
  })()`);
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()) as { traceEvents: TraceEvent[] };
  const [begin, end] = ['work begins', 'work ends'].map(mark => traceEvents.find(({ name }) => name === mark)!);
  return traceEvents
    .filter(({ name, pid, tid, ts }) => name === 'ThreadControllerImpl::RunTask'
      && pid === begin.pid && tid === begin.tid && ts > begin.ts && ts < end.ts)
    .map(({ tdur = 0 }) => Math.round(tdur / 1000))
    .sort((a, b) => b - a);
}
