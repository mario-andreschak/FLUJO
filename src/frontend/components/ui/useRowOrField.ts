'use client';

import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Whether a choice field stands in the place of a row of names: `always`, or where the names need more room side by side
 * than `place` has. `row` finds the row in it.
 */
export function useRowOrField(names: string, row: string, always = false) {
  const place = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState({ names, width: 0 });
  const [room, setRoom] = useState(0);
  const isField = always || (line.names === names && line.width > room);
  useLayoutEffect(() => {
    const element = place.current;
    if (!element) return undefined;
    const shown = element.querySelector(row);
    const measure = () => {
      if (shown) setLine({ names, width: shown.scrollWidth });
      setRoom(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (shown) observer.observe(shown);
    return () => observer.disconnect();
  }, [names, row, isField]);
  return { place, isField };
}
