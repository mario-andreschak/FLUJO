"use client";

import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import PageHead, { type PageHeadProps } from './PageHead';
import { WIDE_PAGE } from './pageMargins';

interface PageLayoutFrameProps {
  children: ReactNode;
  /** The greatest width of what follows the title. The title always keeps the shared page edge. */
  width?: number | string;
  /** Marks an element for a tour without making a second page frame. */
  tour?: string;
}

export type PageLayoutProps = PageLayoutFrameProps & (
  | (Omit<PageHeadProps, 'compact'> & { head?: never })
  | { head: ReactNode; title?: never; description?: never; action?: never; back?: never; leading?: never; badge?: never }
);

/** The shared edge and title line of every page. */
export default function PageLayout({ children, width, tour, head: customHead, ...head }: PageLayoutProps) {
  return (
    <Box
      data-page-layout
      data-tour={tour}
      sx={{
        ...WIDE_PAGE,
        minWidth: 0,
        '@media (max-width: 639.95px)': {
          '&:has([data-details-open="true"]) :is(& > header, [data-tabs])': { display: 'none' },
          '&:has([data-details-open="true"]) > [data-page-content]': { mt: 0 },
        },
      }}
    >
      {customHead ?? <PageHead {...head as PageHeadProps} />}
      <Box
        data-page-content
        data-page-width={width}
        sx={{ width: '100%', maxWidth: width, mt: 3, minWidth: 0 }}
      >
        {children}
      </Box>
    </Box>
  );
}
