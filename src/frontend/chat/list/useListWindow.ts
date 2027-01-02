import isEqual from 'lodash/isEqual';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { shiftOf, type ListLayout, type PlacedRow } from './listLayout';

/** Rows are drawn so far before they come into view, and new ones are added in steps of this size. */
const AHEAD = 800;
const STEP = 200;

interface View {
  from: number;
  to: number;
}

/** A list with the part of it that the person saw. */
interface Seen {
  shown: ShownList;
  view: View;
}

interface ShownList {
  /** Another name is another list, for example a search. */
  name: string;
  /** Neither a search nor a filter. */
  isWhole: boolean;
  layout: ListLayout;
}

function lookAt(scroller: HTMLElement, list: HTMLElement): View {
  const from = scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
  return { from, to: from + scroller.clientHeight };
}

function scrollOn(scroller: HTMLElement, by: number) {
  if (by) scroller.scrollTop += by;
}

/** Where the rows the person saw stand now. The beginning of the list stays the beginning, so that new ones are seen. */
function sameRows({ shown, view: { from, to } }: Seen, layout: ListLayout): number {
  return from > 0 ? from + shiftOf(shown.layout, layout, from, to) : from;
}

/**
 * Which part of the list is drawn. When rows come or go above what the person looks at, the picture stands still.
 * Another list starts at its beginning, and the whole list comes back where the person left it.
 */
export function useListWindow(scroller: HTMLElement | null, { name, isWhole, layout }: ShownList) {
  const [list, setList] = useState<HTMLElement | null>(null);
  const [drawn, setDrawn] = useState({ from: 0, to: 2 * AHEAD });
  const onScreen = useRef(drawn);
  const last = useRef<Seen>(undefined);
  const whole = useRef<Seen>(undefined);

  const look = useCallback((scroller: HTMLElement, list: HTMLElement) => {
    const view = lookAt(scroller, list);
    if (last.current) last.current = { ...last.current, view };
    return view;
  }, []);

  useLayoutEffect(() => { onScreen.current = drawn; }, [drawn]);

  useLayoutEffect(() => {
    if (!scroller || !list) return;
    const before = last.current;
    const { from } = lookAt(scroller, list);
    if (before && before.shown.name !== name) {
      if (before.shown.isWhole) whole.current = before;
      const left = whole.current?.shown.name === name ? whole.current : undefined;
      scrollOn(scroller, left ? sameRows(left, layout) - from : -scroller.scrollTop);
    } else if (before && before.shown.layout !== layout && before.view.from > 0) {
      scrollOn(scroller, sameRows(before, layout) - from);
    }
    last.current = { shown: { name, isWhole, layout }, view: lookAt(scroller, list) };
  }, [name, isWhole, layout, scroller, list]);

  useLayoutEffect(() => {
    if (!scroller || !list) return undefined;
    // Mostly the rows are there already, and those further on are drawn right after this picture. A jump to a far place
    // draws them in the same picture, so that nobody sees an empty list.
    const draw = () => {
      const { from, to } = look(scroller, list);
      const next = { from: Math.floor((from - AHEAD) / STEP) * STEP, to: Math.ceil((to + AHEAD) / STEP) * STEP };
      const drawNext = () => setDrawn(now => isEqual(now, next) ? now : next);
      if (Math.max(from, 0) >= onScreen.current.from && to <= onScreen.current.to) drawNext();
      else flushSync(drawNext);
    };
    scroller.addEventListener('scroll', draw, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(draw);
    observer?.observe(scroller);
    observer?.observe(list);
    return () => {
      scroller.removeEventListener('scroll', draw);
      observer?.disconnect();
    };
  }, [scroller, list, look]);

  /** Whether the row could be brought into view. The heading of its group may stand still above the rows. */
  const showRow = useCallback((row: PlacedRow, where?: 'at the top'): boolean => {
    if (!scroller || !list || !last.current) return false;
    const { from, to } = lookAt(scroller, list);
    const { rows, groups } = last.current.shown.layout;
    const { top: groupTop, first } = groups[row.group];
    const top = row.heading ? row.top : row.top - (rows[first].top - groupTop);
    if (top < from || where) scrollOn(scroller, top - from);
    else if (row.top + row.height > to) scrollOn(scroller, row.top + row.height - to);
    look(scroller, list);
    return true;
  }, [scroller, list, look]);

  return { list, setList, drawn, showRow };
}
