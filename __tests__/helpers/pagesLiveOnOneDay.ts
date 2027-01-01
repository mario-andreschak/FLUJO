import { expect } from '@jest/globals';

const DAY = '2026-12-30T12:00:00Z';

/**
 * Every test of a page begins on this day, and time goes on from there. FLUJO leaves the year out of dates of this year,
 * so on the calendar of the computer a test with a fixed date would break each January.
 */
export function pagesLiveOnOneDay(): void {
  if (!/[\\/]__tests__[\\/]frontend[\\/]/.test(expect.getState().testPath ?? '')) return;
  const RealDate = Date;
  const ahead = RealDate.parse(DAY) - RealDate.now();
  const now = () => RealDate.now() + ahead;
  function PageDate(...parts: unknown[]) {
    const date = Reflect.construct(RealDate, parts.length ? parts : [now()], new.target ?? RealDate) as Date;
    return new.target ? date : date.toString();
  }
  Object.setPrototypeOf(PageDate, RealDate);
  PageDate.prototype = RealDate.prototype;
  globalThis.Date = Object.assign(PageDate, { now }) as unknown as DateConstructor;
}
