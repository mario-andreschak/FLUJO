import { useEffect } from 'react';
import { layOnTop } from '@/frontend/utils/onTop';
import { useLatest } from './useLatest';

/** While something lies over the page, Back closes it and stays on the page. */
export function useOnTop(isOnTop: boolean, close: () => void): void {
  const latest = useLatest(close);
  useEffect(() => isOnTop ? layOnTop(() => latest.current()) : undefined, [isOnTop, latest]);
}

/** The same for what fills the window without being a menu, a question or a sheet, which hear Escape by themselves. */
export function useCoversPage(covers: boolean, close: () => void): void {
  useOnTop(covers, close);
  const latest = useLatest(close);
  useEffect(() => {
    if (!covers) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [covers, latest]);
}

/** The same for each of several things that opened out of one another. */
export function OnTop({ close }: { close: () => void }): null {
  useOnTop(true, close);
  return null;
}
