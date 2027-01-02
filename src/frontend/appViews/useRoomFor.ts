'use client';

import { useCallback, useState } from 'react';
import { columnsFor } from './tiles';

/** How many columns of tiles fit into the element that gets `grid`, and how wide it is. */
export function useRoomFor(): { grid: (element: HTMLElement | null) => (() => void) | undefined; columns: number; width: number } {
  const [width, setWidth] = useState(Infinity);
  const grid = useCallback((element: HTMLElement | null) => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setWidth(element.clientWidth || Infinity);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { grid, columns: columnsFor(width), width };
}
