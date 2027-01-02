/** Stands in for `next/navigation`: the address of the test window, also when a page changes it by itself. */
import { useMemo, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const tell = () => listeners.forEach(listener => listener());
window.addEventListener('popstate', tell);
for (const change of ['pushState', 'replaceState'] as const) {
  const real = window.history[change].bind(window.history);
  window.history[change] = (...facts) => {
    real(...facts);
    tell();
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

const router = {
  push: (href: string) => window.history.pushState(null, '', href),
  replace: (href: string) => window.history.replaceState(null, '', href),
  back: () => window.history.back(),
  prefetch: () => undefined,
};

export const useRouter = () => router;
export const usePathname = () => useSyncExternalStore(subscribe, () => window.location.pathname);
export const useSearchParams = () => {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  return useMemo(() => new URLSearchParams(search), [search]);
};
