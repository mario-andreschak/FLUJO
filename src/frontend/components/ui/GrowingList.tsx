"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';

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
  const end = useRef<HTMLLIElement>(null);
  const shown = Math.max(grown, atLeast + STEP);
  const hasMore = shown < items.length;

  useEffect(() => {
    if (!hasMore || !end.current) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setGrown(shown + STEP);
      },
      { rootMargin: '800px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasMore, shown]);

  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, '& > li + li': { mt: 0.25 } }}>
      {items.slice(0, shown).map(children)}
      {hasMore ? <li ref={end} aria-hidden="true" /> : null}
    </Box>
  );
}
