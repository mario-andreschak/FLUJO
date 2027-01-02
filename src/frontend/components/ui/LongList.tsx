"use client";

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import QuietButton from './QuietButton';

const STEP = 50;
const STEP_OF_MAIN = 100;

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
  /** Rows touch each other, because the page draws frames around some of them together. */
  isJoined?: boolean;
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
export default function LongList<Item>({ items, itemKey, children, label, main = false, isJoined = false, first = main ? STEP_OF_MAIN : STEP, atLeast = -1, total = items.length, onMore }: LongListProps<Item>) {
  const { t } = useI18n();
  const [shown, setShown] = useState(first);
  const list = useRef<HTMLUListElement>(null);
  const inUse = useRef<{ key: string; index: number } | null>(null);
  if (atLeast >= shown) setShown(atLeast + first);
  const rest = total - shown;
  const isComing = items.length < Math.min(shown, total);
  const grow = () => {
    const wanted = shown + (main ? STEP_OF_MAIN : STEP);
    setShown(wanted);
    onMore?.(wanted);
  };

  const end = useMoreOnScroll(rest > 0 && !isComing && (main || shown > first) ? grow : null, 800);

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
        data-rows={main ? undefined : ''}
        aria-label={label}
        sx={{ listStyle: 'none', m: 0, p: 0, minWidth: 0, '& > li + li': isJoined ? {} : main ? { mt: 0.25 } : { borderTop: 1, borderColor: 'divider' } }}
      >
        {items.slice(0, shown).map((item, index) => {
          const key = itemKey(item);
          return (
            <li key={key} tabIndex={-1} onFocus={() => { inUse.current = { key, index }; }}>
              {children(item, index)}
            </li>
          );
        })}
      </Box>
      {rest > 0 ? (
        <QuietButton ref={end} onClick={grow} sx={main ? undefined : { ml: -0.5 }}>
          {t('ui.showMore', { count: rest })}
        </QuietButton>
      ) : null}
    </>
  );
}
