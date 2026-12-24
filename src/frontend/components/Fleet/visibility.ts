import { useSyncExternalStore } from 'react';

/** True while the page sits in a background tab or a minimised window, where reading again only costs. */
export function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function followVisibility(changed: () => void): () => void {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}

export function usePageHidden(): boolean {
  return useSyncExternalStore(followVisibility, pageHidden, () => false);
}
