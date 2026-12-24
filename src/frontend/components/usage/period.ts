import type { StatisticsDailyBucket } from '@/shared/types/statistics';
import { dayAfter } from '@/frontend/services/statistics';

export const PERIODS = ['today', '7', '30', '90', 'month', 'year', 'all'] as const;
type PeriodName = typeof PERIODS[number];
/** Days a person looks at. `days` are days they chose themselves. */
export interface Period {
  name: PeriodName | 'days';
  from: string;
  to: string;
}

const EVERYTHING = '1970-01-01';
const isDay = (value: string | null): value is string =>
  value !== null && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value));

export function periodNamed(name: PeriodName, today: string): Period {
  const from = {
    today,
    7: dayAfter(today, -6),
    30: dayAfter(today, -29),
    90: dayAfter(today, -89),
    month: `${today.slice(0, 7)}-01`,
    year: dayAfter(today, -364),
    all: EVERYTHING,
  }[name];
  return { name, from, to: today };
}

/** Days in any order, and one day when only one is known. */
export function periodOfDays(one: string, other: string): Period | undefined {
  const [from, to] = [one || other, other || one].sort();
  return isDay(from) && isDay(to) ? { name: 'days', from, to } : undefined;
}

/** What an address asks for: `?period=30`, or `?from=…&to=…`, or the last 7 days. */
export function periodIn(address: URLSearchParams, today: string): Period {
  const days = periodOfDays(address.get('from') ?? '', address.get('to') ?? '');
  if (days) return days;
  return periodNamed(PERIODS.find(name => name === address.get('period')) ?? '7', today);
}

export const addressOfPeriod = ({ name, from, to }: Period): Record<'period' | 'from' | 'to', string | null> =>
  (name === 'days' ? { period: null, from, to } : { period: name === '7' ? null : name, from: null, to: null });

export type BarStep = 'day' | 'week' | 'month';
/** One bar of a chart: a day, seven days or a calendar month. */
export interface UsageBar {
  from: string;
  to: string;
  days: StatisticsDailyBucket[];
}

const DAYS_AS_DAYS = 62;
const DAYS_AS_WEEKS = 7 * DAYS_AS_DAYS;
const isBusy = ({ summary }: StatisticsDailyBucket): boolean => summary.runs > 0 || summary.providerAttempts > 0;

/** Days without any record are bars too. "Everything" begins with the first day something happened. */
export function barsOf(daily: readonly StatisticsDailyBucket[], period: Period): { step: BarStep; bars: UsageBar[] } {
  const known = new Map(daily.map(bucket => [bucket.date, bucket]));
  const days: string[] = [];
  const first = period.name === 'all' ? daily.find(isBusy)?.date ?? period.to : period.from;
  for (let day = first; day <= period.to; day = dayAfter(day, 1)) days.push(day);
  const step = days.length <= DAYS_AS_DAYS ? 'day' : days.length <= DAYS_AS_WEEKS ? 'week' : 'month';
  const groups = Map.groupBy(days.entries(), ([index, day]) => {
    if (step === 'month') return day.slice(0, 7);
    return step === 'day' ? day : Math.floor((days.length - 1 - index) / 7);
  });
  return {
    step,
    bars: [...groups.values()].map(entries => ({
      from: entries[0][1],
      to: entries.at(-1)![1],
      days: entries.flatMap(([, day]) => known.get(day) ?? []),
    })),
  };
}
