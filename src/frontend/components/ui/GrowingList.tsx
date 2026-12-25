"use client";

import React, { useState } from 'react';
import { Box } from '@mui/material';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';

const STEP = 100;

export interface GrowingListProps<Item> {
  items: readonly Item[];
  /** This one is there from the start, for example the open one. */
  atLeast?: number;
  children: (item: Item, index: number) => React.ReactNode;
}

/** Makes the rows a person can see, and more as they go down, so that thousands open as fast as three. */
export default function GrowingList<Item>({ items, atLeast = 0, children }: GrowingListProps<Item>) {
  const [grown, setGrown] = useState(STEP);
  const shown = Math.max(grown, atLeast + STEP);
  const hasMore = shown < items.length;
  const end = useMoreOnScroll(hasMore ? () => setGrown(shown + STEP) : null, 800);

  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, '& > li + li': { mt: 0.25 } }}>
      {items.slice(0, shown).map(children)}
      {hasMore ? <li key={shown} ref={end} aria-hidden="true" /> : null}
    </Box>
  );
}
