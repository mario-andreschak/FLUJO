import React, { useSyncExternalStore } from 'react';

const ADDRESS_CHANGED = 'address-changed';

/** For jest.mock('next/navigation'): the address bar of the test page, with history like in the app. */
export const navigation = {
  useRouter: () => ({ push: (href: string) => window.history.pushState(null, '', href), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(useSyncExternalStore((changed) => {
    window.addEventListener(ADDRESS_CHANGED, changed);
    return () => window.removeEventListener(ADDRESS_CHANGED, changed);
  }, () => window.location.search)),
};

for (const name of ['pushState', 'replaceState'] as const) {
  const original = window.history[name].bind(window.history);
  window.history[name] = (...args: Parameters<History['pushState']>) => {
    original(...args);
    window.dispatchEvent(new Event(ADDRESS_CHANGED));
  };
}

/** For jest.mock('next/link'). */
export const linkModule = {
  __esModule: true,
  default: ({ href, onClick, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
        window.history.pushState(null, '', href);
      }}
    />
  ),
};
