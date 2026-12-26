'use client';

import { use, useEffect, useEffectEvent } from 'react';
import { useIsVisible } from '@/frontend/hooks/useIsVisible';
import { createAsking } from '../store/asking';
import { IsPageOnTop } from './sheetPages';

const { pause } = createAsking();

/**
 * Looks again and again for what the person does elsewhere, as long as they can see this page and it is wanted. `look`
 * answers true when there is nothing more to look for.
 */
export function useLooking(isWanted: boolean, look: (signal: AbortSignal) => Promise<boolean>) {
  const isWindowVisible = useIsVisible();
  const isLooking = use(IsPageOnTop) && isWindowVisible && isWanted;
  const lookNow = useEffectEvent(look);
  useEffect(() => {
    if (!isLooking) return undefined;
    const gone = new AbortController();
    const { signal } = gone;
    void (async () => {
      while (!signal.aborted) {
        if (await lookNow(signal).catch(() => false)) return;
        await pause(2, signal);
      }
    })();
    return () => gone.abort();
  }, [isLooking]);
}
