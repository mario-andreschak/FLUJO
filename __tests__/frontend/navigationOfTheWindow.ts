import type React from 'react';

/** next/navigation in the shape a page uses: the address of the window, also after pushState. */
export function navigationOfTheWindow() {
  const { useSyncExternalStore, useMemo } = jest.requireActual<typeof React>('react');
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach(listener => listener());
  window.addEventListener('popstate', tell);
  for (const name of ['pushState', 'replaceState'] as const) {
    const real = window.history[name].bind(window.history);
    window.history[name] = (...args: Parameters<History['pushState']>) => { real(...args); tell(); };
  }
  return {
    useRouter: () => ({ push: (address: string) => window.history.pushState(null, '', address) }),
    usePathname: () => window.location.pathname,
    useSearchParams: () => {
      const search = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
}
