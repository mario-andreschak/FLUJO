import { useCallback, useRef } from 'react';
import type { PopoverActions } from '@mui/material';

/** A small window keeps all of itself inside the browser window when its content grows after it opened. */
export function useStayInView() {
  const action = useRef<PopoverActions>(null);
  const content = useCallback((element: HTMLElement | null) => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => action.current?.updatePosition());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { action, content };
}
