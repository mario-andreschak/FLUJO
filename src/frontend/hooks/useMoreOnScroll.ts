"use client";

import { useEffect, useState } from 'react';
import { useLatest } from './useLatest';

/**
 * Loads the next part of a list when its end comes into view. Put the returned ref on the "Load more" button: it stays
 * the way to go on where scrolling cannot do it. Pass `null` while a part is loading, after an error and at the end.
 */
export function useMoreOnScroll(more: (() => void) | null): (element: HTMLElement | null) => void {
  const [button, setButton] = useState<HTMLElement | null>(null);
  const latest = useLatest(more);
  const canGoOn = more !== null;
  useEffect(() => {
    if (!button || !canGoOn || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) latest.current?.();
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [button, canGoOn, latest]);
  return setButton;
}
