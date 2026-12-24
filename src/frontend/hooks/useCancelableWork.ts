import { useEffect, useMemo, useRef } from 'react';

/** Work the person can cancel. Leaving the page or dialog that started it cancels it too. */
export function useCancelableWork(): { begin(): AbortSignal; cancel(): void } {
  const current = useRef<AbortController | null>(null);
  const work = useMemo(() => ({
    begin: () => {
      current.current = new AbortController();
      return current.current.signal;
    },
    cancel: () => current.current?.abort(),
  }), []);
  useEffect(() => work.cancel, [work]);
  return work;
}
