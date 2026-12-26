import { useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLater } from './timing';
import { useOnTheWay } from './useOnTheWay';

const fetched = new Set<string>();
const yes = () => true;
const savesData = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
const belongsToPage = ({ name }: PerformanceEntry) => name.includes('/_next/static/') || name.includes('_rsc=');
const timeOnLine = ({ requestStart, responseEnd }: PerformanceResourceTiming) => responseEnd - requestStart;

/** Fetches a page before it is opened, unless the person wants to save data. */
export function usePageAhead(): (path: string) => void {
  const router = useRouter();
  return useCallback((path) => {
    if (savesData()) return;
    fetched.add(path);
    router.prefetch(path, { kind: 'full' });
  }, [router]);
}

/**
 * Fetches the pages at `paths` one after the other. The next one waits until the line is quiet: nothing of a page has come
 * for twice as long as the slowest file took. What the person opens meanwhile goes first.
 */
export function usePagesAhead(paths: readonly string[]): void {
  const fetchAhead = usePageAhead();
  const later = useLater();
  const isGoing = useOnTheWay(false, yes);
  useEffect(() => {
    if (isGoing || savesData()) return undefined;
    let slowest = 0;
    const fetchNext = () => {
      const next = paths.find(path => path !== window.location.pathname && !fetched.has(path));
      if (next) fetchAhead(next);
    };
    const observer = new PerformanceObserver(list => {
      const files = (list.getEntries() as PerformanceResourceTiming[]).filter(belongsToPage);
      if (!files.length) return;
      slowest = Math.max(slowest, ...files.map(timeOnLine));
      later(fetchNext, 2 * slowest);
    });
    observer.observe({ type: 'resource', buffered: true });
    return () => {
      observer.disconnect();
      later.cancel();
    };
  }, [paths, isGoing, fetchAhead, later]);
}
