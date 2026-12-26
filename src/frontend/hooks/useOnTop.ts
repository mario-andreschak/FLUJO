import { useEffect } from 'react';
import { layOnTop } from '@/frontend/utils/onTop';
import { useLatest } from './useLatest';

/** While something lies over the page, Back closes it and stays on the page. */
export function useOnTop(isOnTop: boolean, close: () => void): void {
  const latest = useLatest(close);
  useEffect(() => isOnTop ? layOnTop(() => latest.current()) : undefined, [isOnTop, latest]);
}

/** The same for each of several things that opened out of one another. */
export function OnTop({ close }: { close: () => void }): null {
  useOnTop(true, close);
  return null;
}
