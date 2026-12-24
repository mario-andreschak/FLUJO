import { useLayoutEffect, useRef, useState } from 'react';

const NAME = 'usagePlace';

interface Place {
  table: string;
  pages: number;
  row: string;
  /** Where the row stood in the window. */
  top: number;
}

const placeIn = (table: string): Place | undefined => {
  const place = (window.history.state as { [NAME]?: Place } | null)?.[NAME];
  return place?.table === table ? place : undefined;
};

/** The entry of the browser's history remembers which row led away, so Back returns to it. */
export function useKeptPlace(table: string) {
  const [kept] = useState(() => placeIn(table));
  return {
    pages: kept?.pages ?? 1,
    kept,
    keep: (row: string, pages: number, top: number) => {
      const place: Place = { table, pages, row, top };
      window.history.replaceState({ ...window.history.state, [NAME]: place }, '');
    },
  };
}

/** Puts the row that led away where it stood, as soon as it is there again. */
export function useReturnTo(kept: Place | undefined, isThere: boolean) {
  const table = useRef<HTMLTableElement>(null);
  const waiting = useRef(kept);
  useLayoutEffect(() => {
    if (!waiting.current || !isThere) return;
    const { row, top } = waiting.current;
    waiting.current = undefined;
    const link = [...table.current?.querySelectorAll('a') ?? []].find(({ dataset }) => dataset.row === row);
    if (!link) return;
    link.focus({ preventScroll: true });
    window.scrollBy(0, link.getBoundingClientRect().top - top);
  }, [isThere]);
  return table;
}
