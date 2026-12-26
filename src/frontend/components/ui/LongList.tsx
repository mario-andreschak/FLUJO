"use client";

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import QuietButton from './QuietButton';

const FIRST = 50;
const GROWS_BY = 100;

export interface LongListProps<Item> {
  items: readonly Item[];
  itemKey: (item: Item) => string;
  children: (item: Item, index: number) => React.ReactNode;
  /** Names the list for a screen reader when no heading does. */
  label?: string;
  /** How many are there before "Show more". After that more come by themselves as the person goes down. */
  first?: number;
  /** What the page is about: its rows stand apart without lines, and more come by themselves from the start. */
  main?: boolean;
  /** This one is there from the start, for example the open one. */
  atLeast?: number;
  /** For `items` that are only the first of more: how many there are, and what gets as many as are to be shown. */
  total?: number;
  onMore?: (wanted: number) => void;
}

/**
 * Rows under each other, of which only a part is made at first, so 2,000 entries open as fast as three.
 * When the row in use goes away, the focus moves to the one that takes its place.
 */
export default function LongList<Item>({
  items, itemKey, children, label, main = false, first = main ? GROWS_BY : FIRST, atLeast = -1, total = items.length, onMore,
}: LongListProps<Item>) {
  const { t } = useI18n();
  const [shown, setShown] = useState(first);
  const list = useRef<HTMLUListElement>(null);
  const inUse = useRef<{ key: string; index: number } | null>(null);
  if (atLeast >= shown) setShown(atLeast + first);
  const rest = total - shown;
  const growsItself = main || shown > first;
  const goesOn = growsItself && rest > 0 && items.length >= shown;
  const showMore = () => {
    setShown(shown + GROWS_BY);
    onMore?.(shown + GROWS_BY);
  };

  const end = useMoreOnScroll(goesOn ? showMore : null, 800);

  useLayoutEffect(() => {
    const row = inUse.current;
    if (!row || items.some((item) => itemKey(item) === row.key)) return;
    inUse.current = null;
    if (document.activeElement !== document.body) return;
    const rows = list.current?.children;
    const next = rows?.[Math.min(row.index, rows.length - 1)];
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
  }, [itemKey, items]);

  return (
    <>
      <Box
        component="ul"
        ref={list}
        aria-label={label}
        sx={{ listStyle: 'none', m: 0, p: 0, minWidth: 0, '& > li + li': main ? { mt: 0.25 } : { borderTop: 1, borderColor: 'divider' } }}
      >
        {items.slice(0, shown).map((item, index) => {
          const key = itemKey(item);
          return (
            <li key={key} tabIndex={-1} onFocus={() => { inUse.current = { key, index }; }}>
              {children(item, index)}
            </li>
          );
        })}
        {goesOn ? <li key={shown} ref={end} aria-hidden="true" /> : null}
      </Box>
      {rest > 0 && !growsItself ? (
        <QuietButton onClick={showMore}>
          {t('ui.showMore', { count: rest })}
        </QuietButton>
      ) : null}
    </>
  );
}
