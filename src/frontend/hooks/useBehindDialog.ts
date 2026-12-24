"use client";

import { useCallback, useState, useSyncExternalStore } from 'react';

/**
 * True while a dialog, drawer or menu is in front of the page this element belongs to. FLUJO's dialogs
 * mark the page behind them with `aria-hidden`, so a message shown there cannot be read or used, and on
 * a phone it covers the buttons of the dialog.
 */
export function useBehindDialog(): { place: (element: Element | null) => void; behind: boolean } {
  const [page, setPage] = useState<Element | null>(null);
  const place = useCallback((element: Element | null) => setPage(element?.closest('body > *') ?? null), []);
  const subscribe = useCallback((changed: () => void) => {
    if (!page) return () => {};
    const observer = new MutationObserver(changed);
    observer.observe(page, { attributes: true, attributeFilter: ['aria-hidden'] });
    return () => observer.disconnect();
  }, [page]);
  const behind = useSyncExternalStore(subscribe, () => page?.getAttribute('aria-hidden') === 'true', () => false);
  return { place, behind };
}
