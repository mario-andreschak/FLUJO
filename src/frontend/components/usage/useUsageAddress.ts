import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useInterval } from '@/frontend/hooks/timing';
import { ownTimeZone, readStatisticsFilters, todayIn } from '@/frontend/services/statistics';
import { addressOfPeriod, periodIn, type Period } from './period';

export type AddressChanges = Record<string, string | readonly string[] | null>;

export const USAGE_PAGE = '/statistics';
export const ALL_NUMBERS_PAGE = '/statistics/all';
const LOOK_AT_THE_CLOCK_MS = 60_000;

/** What a page about usage shows stands in its address, so Back, reload and a copied link keep it. */
export function useUsageAddress(page: typeof USAGE_PAGE | typeof ALL_NUMBERS_PAGE) {
  const params = useSearchParams();
  const [today, setToday] = useState(() => todayIn(ownTimeZone()));
  useInterval(() => setToday(todayIn(ownTimeZone())), LOOK_AT_THE_CLOCK_MS);
  const period = useMemo(() => periodIn(new URLSearchParams(params), today), [params, today]);
  const filters = useMemo(() => readStatisticsFilters(new URLSearchParams(params)), [params]);

  const hrefWith = useCallback((changes: AddressChanges, target: string = page) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      next.delete(name);
      for (const item of typeof value === 'string' ? [value] : value ?? []) next.append(name, item);
    }
    const query = next.toString();
    return query ? `${target}?${query}` : target;
  }, [params, page]);
  const change = useCallback((changes: AddressChanges) => {
    window.history.pushState(null, '', hrefWith(changes));
  }, [hrefWith]);

  return {
    params,
    period,
    filters,
    hrefWith,
    hrefOfPeriod: (wanted: Period) => hrefWith(addressOfPeriod(wanted)),
    change,
    choosePeriod: (wanted: Period) => change(addressOfPeriod(wanted)),
  };
}
