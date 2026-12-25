"use client";

import { useEffect, useState } from 'react';
import { useLatest } from './useLatest';

/**
 * Goes on with a list when its end comes into view, or `earlyPx` before that. Put the returned ref on the "Load more"
 * button: it stays the way to go on where scrolling cannot do it. Pass `null` while a part is loading, after an error
 * and at the end.
 */
export function useMoreOnScroll(more: (() => void) | null, earlyPx = 0): (element: HTMLElement | null) => void {
  const [button, setButton] = useState<HTMLElement | null>(null);
  const latest = useLatest(more);
  const canGoOn = more !== null;
  useEffect(() => {
    if (!button || !canGoOn || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) latest.current?.();
    }, { rootMargin: `${earlyPx}px` });
    observer.observe(button);
    return () => observer.disconnect();
  }, [button, canGoOn, earlyPx, latest]);
  return setButton;
}
