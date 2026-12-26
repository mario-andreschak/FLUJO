"use client";

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

const STEP = 50;

export interface LongListProps<Item> {
  items: readonly Item[];
  itemKey: (item: Item) => string;
  children: (item: Item) => React.ReactNode;
  /** Names the list for a screen reader when no heading does. */
  label?: string;
  /** How many are there before "Show more". */
  step?: number;
  /** For `items` that are only the first of more: how many there are, and what gets as many as are to be shown. */
  total?: number;
  onMore?: (wanted: number) => void;
}

/**
 * Rows under each other. A long list starts with a part and shows more on request, so 2,000 entries stay quick.
 * When the row in use goes away, the focus moves to the one that takes its place.
 */
export default function LongList<Item>({ items, itemKey, children, label, step = STEP, total = items.length, onMore }: LongListProps<Item>) {
  const { t } = useI18n();
  const [limit, setLimit] = useState(step);
  const list = useRef<HTMLUListElement>(null);
  const inUse = useRef<{ key: string; index: number } | null>(null);
  const rest = total - limit;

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
        sx={{ listStyle: 'none', m: 0, p: 0, minWidth: 0, '& > li + li': { borderTop: 1, borderColor: 'divider' } }}
      >
        {items.slice(0, limit).map((item, index) => {
          const key = itemKey(item);
          return (
            <li key={key} tabIndex={-1} onFocus={() => { inUse.current = { key, index }; }}>
              {children(item)}
            </li>
          );
        })}
      </Box>
      {rest > 0 ? (
        <QuietButton
          onClick={() => {
            setLimit(limit + step);
            onMore?.(limit + step);
          }}
        >
          {t('ui.showMore', { count: rest })}
        </QuietButton>
      ) : null}
    </>
  );
}
