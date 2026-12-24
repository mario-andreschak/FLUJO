import type { StatisticsDateRange } from '@/shared/types/statistics';
import { SLOT_MS } from './dayRecords';
import { dayName, dayNumber } from './files';

const DAY_MS = 86_400_000;
const formats = new Map<string, Intl.DateTimeFormat>();

export function isTimeZone(value: string): boolean {
  try {
    return Boolean(formatOf(value));
  } catch {
    return false;
  }
}

function formatOf(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formats.set(timeZone, format);
  }
  return format;
}

/** The calendar day a moment belongs to for somebody in this time zone. */
export function localDay(moment: number, timeZone = 'UTC'): string {
  return timeZone === 'UTC' ? new Date(moment).toISOString().slice(0, 10) : formatOf(timeZone).format(moment);
}

/** The moment a calendar day begins, also where the clock change skips midnight. */
export function startOfDay(day: string, timeZone = 'UTC'): number {
  const midnight = dayNumber(day) * DAY_MS;
  if (timeZone === 'UTC') return midnight;
  // Clocks are at most 14 hours ahead of UTC and 12 behind it, and differ from it by whole slots.
  let before = midnight / SLOT_MS - 15 * 4;
  let after = midnight / SLOT_MS + 13 * 4;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localDay(middle * SLOT_MS, timeZone) < day) before = middle;
    else after = middle;
  }
  return after * SLOT_MS;
}

export interface LocalDays {
  /** The first moment, and the first one after. */
  from: number;
  to: number;
  days: string[];
  dayOf: (slot: number) => string | undefined;
}

export function localDays(range: StatisticsDateRange, timeZone?: string): LocalDays {
  if (range.from > range.to) return { from: 0, to: 0, days: [], dayOf: () => undefined };
  const days: string[] = [];
  const starts: number[] = [];
  for (let number = dayNumber(range.from); number <= dayNumber(range.to) + 1; number += 1) {
    days.push(dayName(number));
    starts.push(startOfDay(dayName(number), timeZone));
  }
  const to = starts.pop()!;
  days.pop();
  return {
    from: starts[0],
    to,
    days,
    dayOf: (slot) => {
      const moment = slot * SLOT_MS;
      if (moment < starts[0] || moment >= to) return undefined;
      let index = Math.min(starts.length - 1, Math.floor((moment - starts[0]) / DAY_MS));
      while (moment < starts[index]) index -= 1;
      while (index + 1 < starts.length && moment >= starts[index + 1]) index += 1;
      return days[index];
    },
  };
}
