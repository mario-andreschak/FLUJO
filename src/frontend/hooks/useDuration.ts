'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Says how long something took, in at most two units: "42 s", "3 min", "2 h 5 min". */
export function useDuration(): (milliseconds: number) => string {
  const { formatNumber } = useI18n();
  const part = (value: number, unit: 'hour' | 'minute' | 'second') =>
    formatNumber(Math.floor(value), { style: 'unit', unit, unitDisplay: 'short' });
  return milliseconds => {
    if (milliseconds < MINUTE) return part(milliseconds / SECOND, 'second');
    if (milliseconds < HOUR) return part(milliseconds / MINUTE, 'minute');
    const minutes = (milliseconds % HOUR) / MINUTE;
    const hours = part(milliseconds / HOUR, 'hour');
    return minutes >= 1 ? `${hours} ${part(minutes, 'minute')}` : hours;
  };
}
