import { useMemo, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { exchangeAddress, nextPlace } from '@/frontend/utils/onTop';

const listeners = new Set<() => void>();

const listen = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
};

/** Changes the address, and the page with it at once. */
export function writeAddress(how: 'pushState' | 'replaceState', address: string, state: Record<string, unknown> = {}): void {
  if (how === 'replaceState') exchangeAddress(address, state);
  else window.history.pushState({ ...state, ...nextPlace() }, '', address);
  listeners.forEach(listener => listener());
}

/**
 * What stands behind the `?` while the person is on one of `paths`. Next follows the address only when it finds the time, and
 * until then clicks and letters would go to what was open before.
 */
export function useSearchOf(...paths: string[]): URLSearchParams {
  const known = useSearchParams().toString();
  const search = useSyncExternalStore(
    listen,
    () => paths.includes(window.location.pathname) ? new URLSearchParams(window.location.search).toString() : known,
    () => known,
  );
  return useMemo(() => new URLSearchParams(search), [search]);
}

/** What stands behind the `#`, read like a search. The browser keeps this part for itself, so it may be longer than what a server takes. */
export function useFragmentOf(path: string): URLSearchParams {
  const fragment = useSyncExternalStore(listen, () => window.location.pathname === path ? window.location.hash.slice(1) : '', () => '');
  return useMemo(() => new URLSearchParams(fragment), [fragment]);
}
