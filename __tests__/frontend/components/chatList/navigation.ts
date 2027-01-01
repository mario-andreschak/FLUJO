/** Stands in for `next/navigation`: the address of the test window, also when a page changes it by itself. */
import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
for (const change of ['pushState', 'replaceState'] as const) {
  const real = window.history[change].bind(window.history);
  window.history[change] = (...facts) => {
    real(...facts);
    for (const listener of listeners) listener();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

const router = { push: (href: string) => window.history.pushState(null, '', href), prefetch: () => undefined };

export const useRouter = () => router;
export const usePathname = () => useSyncExternalStore(subscribe, () => window.location.pathname);
export const useSearchParams = () => new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search));
