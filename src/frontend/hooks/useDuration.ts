'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Says how long something took, in at most two units: "42 s", "3 min", "2 h 5 min", "11 days". */
export function useDuration(): (milliseconds: number) => string {
  const { formatNumber } = useI18n();
  const part = (value: number, unit: 'day' | 'hour' | 'minute' | 'second') =>
    formatNumber(Math.floor(value), { style: 'unit', unit, unitDisplay: 'short' });
  const both = (first: string, rest: number, unit: 'hour' | 'minute') => rest >= 1 ? `${first} ${part(rest, unit)}` : first;
  return milliseconds => {
    if (milliseconds < MINUTE) return part(milliseconds / SECOND, 'second');
    if (milliseconds < HOUR) return part(milliseconds / MINUTE, 'minute');
    if (milliseconds < DAY) return both(part(milliseconds / HOUR, 'hour'), (milliseconds % HOUR) / MINUTE, 'minute');
    return both(part(milliseconds / DAY, 'day'), (milliseconds % DAY) / HOUR, 'hour');
  };
}
