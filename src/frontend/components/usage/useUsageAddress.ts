import { useCallback, useMemo, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { ownTimeZone, readStatisticsFilters, todayIn } from '@/frontend/services/statistics';
import { addressOfPeriod, periodIn, type Period } from './period';

export type AddressChanges = Record<string, string | readonly string[] | null>;

export const USAGE_PAGE = '/statistics';
export const ALL_NUMBERS_PAGE = '/statistics/all';
/** What a person looks for in the tables. */
export const SEARCH = 'search';
const LOOK_AT_THE_CLOCK_MS = 60_000;

/** What a page about usage shows stands in its address, so Back, reload and a copied link keep it. */
export function useUsageAddress(page: typeof USAGE_PAGE | typeof ALL_NUMBERS_PAGE) {
  const params = useSearchOf(page);
  const [today, setToday] = useState(() => todayIn(ownTimeZone()));
  useInterval(() => setToday(todayIn(ownTimeZone())), LOOK_AT_THE_CLOCK_MS);
  const period = useMemo(() => periodIn(params, today), [params, today]);
  const filters = useMemo(() => readStatisticsFilters(params), [params]);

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
    writeAddress('pushState', hrefWith(changes));
  }, [hrefWith]);

  return {
    params,
    period,
    filters,
    search: params.get(SEARCH) ?? '',
    /** Typing is no step for Back. */
    changeSearch: (text: string) => writeAddress('replaceState', hrefWith({ [SEARCH]: text || null })),
    hrefWith,
    hrefOfPeriod: (wanted: Period) => hrefWith(addressOfPeriod(wanted)),
    change,
    choosePeriod: (wanted: Period) => change(addressOfPeriod(wanted)),
  };
}
