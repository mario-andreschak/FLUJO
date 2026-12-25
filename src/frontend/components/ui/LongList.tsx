"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

const PART = 100;

export interface LongListProps<Item> {
  items: readonly Item[];
  itemKey: (item: Item) => string;
  children: (item: Item, index: number) => React.ReactNode;
  /** Names the list for a screen reader when no heading does. */
  label?: string;
  /** So many at first, and as many more on request. Without it more come by themselves as the person goes down. */
  step?: number;
  /** This one is there from the start, for example the open one. */
  atLeast?: number;
  /** A little room between the rows instead of a line, for rows that show themselves when they are chosen. */
  apart?: boolean;
}

/**
 * Rows under each other, of which only a part is made at first, so 2,000 entries open as fast as three.
 * When the row in use goes away, the focus moves to the one that takes its place.
 */
export default function LongList<Item>({ items, itemKey, children, label, step, atLeast = -1, apart = false }: LongListProps<Item>) {
  const { t } = useI18n();
  const [grown, setGrown] = useState(step ?? PART);
  const list = useRef<HTMLUListElement>(null);
  const end = useRef<HTMLLIElement>(null);
  const inUse = useRef<{ key: string; index: number } | null>(null);
  const shown = atLeast < 0 ? grown : Math.max(grown, atLeast + PART);
  const rest = items.length - shown;
  const growsItself = step === undefined && rest > 0;

  useEffect(() => {
    if (!growsItself || !end.current) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setGrown(shown + PART);
      },
      { rootMargin: '800px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [growsItself, shown]);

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
        sx={{ listStyle: 'none', m: 0, p: 0, minWidth: 0, '& > li + li': apart ? { mt: 0.25 } : { borderTop: 1, borderColor: 'divider' } }}
      >
        {items.slice(0, shown).map((item, index) => {
          const key = itemKey(item);
          return (
            <li key={key} tabIndex={-1} onFocus={() => { inUse.current = { key, index }; }}>
              {children(item, index)}
            </li>
          );
        })}
        {growsItself ? <li ref={end} aria-hidden="true" /> : null}
      </Box>
      {step !== undefined && rest > 0 ? (
        <QuietButton onClick={() => setGrown(shown + step)}>
          {t('ui.showMore', { count: rest })}
        </QuietButton>
      ) : null}
    </>
  );
}
