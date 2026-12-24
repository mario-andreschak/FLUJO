"use client";

import React, { type DependencyList } from 'react';
import { Box } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import { useScrollRestoration } from '@/frontend/hooks/useScrollRestoration';

export interface ScrollAreaProps {
  /** localStorage key under which the scroll position is persisted (namespaced `flujo-ui:scroll:*`). */
  storageKey: string;
  /** sx applied to the scrolling Box. `overflow: 'auto'` is enforced. */
  sx?: SxProps<Theme>;
  /** Re-attempt restoration when these change (async content that grows after mount). */
  deps?: DependencyList;
  children: React.ReactNode;
}

/** A scrollable region that keeps its place across page changes (#185), for server components that cannot use the hook. */
export default function ScrollArea({ storageKey, sx, deps, children }: ScrollAreaProps) {
  const { ref } = useScrollRestoration<HTMLDivElement>(storageKey, { deps });
  return <Box ref={ref} sx={{ ...sx, overflow: 'auto' }}>{children}</Box>;
}
