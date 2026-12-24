import isEqual from 'lodash/isEqual';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { shiftOf, type ListLayout, type PlacedRow } from './listLayout';

/** Rows are drawn so far before they come into view, and new ones are added in steps of this size. */
const AHEAD = 400;
const STEP = 200;

function lookAt(scroller: HTMLElement, list: HTMLElement) {
  const from = scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
  return { from, to: from + scroller.clientHeight };
}

function scrollOn(scroller: HTMLElement, by: number) {
  if (by) scroller.scrollTop += by;
}

/**
 * Which part of the list is drawn. When rows come or go above what the person looks at, the picture stands still; at
 * the beginning of the list the new ones are seen.
 */
export function useListWindow(scroller: HTMLElement | null, layout: ListLayout) {
  const [list, setList] = useState<HTMLElement | null>(null);
  const [drawn, setDrawn] = useState({ from: 0, to: 2 * AHEAD });
  const before = useRef(layout);

  useLayoutEffect(() => {
    const previous = before.current;
    before.current = layout;
    if (previous === layout || !scroller || !list) return;
    const { from, to } = lookAt(scroller, list);
    if (from > 0) scrollOn(scroller, shiftOf(previous, layout, from, to));
  }, [layout, scroller, list]);

  useLayoutEffect(() => {
    if (!scroller || !list) return undefined;
    // Drawn in the same picture as the scrolling: a jump to a far place never shows an empty list.
    const look = () => {
      const { from, to } = lookAt(scroller, list);
      const next = { from: Math.floor((from - AHEAD) / STEP) * STEP, to: Math.ceil((to + AHEAD) / STEP) * STEP };
      flushSync(() => setDrawn(now => isEqual(now, next) ? now : next));
    };
    scroller.addEventListener('scroll', look, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(look);
    observer?.observe(scroller);
    observer?.observe(list);
    return () => {
      scroller.removeEventListener('scroll', look);
      observer?.disconnect();
    };
  }, [scroller, list]);

  const showRow = useCallback((row: PlacedRow) => {
    if (!scroller || !list) return;
    const { from, to } = lookAt(scroller, list);
    const top = row.place === 0 ? 0 : row.top;
    if (top < from) scrollOn(scroller, top - from);
    else if (row.top + row.height > to) scrollOn(scroller, row.top + row.height - to);
  }, [scroller, list]);

  return { list, setList, drawn, showRow };
}
