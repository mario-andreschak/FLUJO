'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';

/** The heading that stands above already, so a group with the same name does not repeat it. */
export const HeadingAbove = createContext<string | undefined>(undefined);

/** Settings that belong together, under a small heading. */
export default function Group({ title, children }: { title: string; children: ReactNode }) {
  const isSaid = useContext(HeadingAbove) === title;
  return (
    <Box role="group" aria-label={title} sx={{ minWidth: 0 }}>
      {!isSaid && <Typography component="h4" variant="h4" sx={{ mb: 1.5 }}>{title}</Typography>}
      <Stack spacing={2.5}>{children}</Stack>
    </Box>
  );
}
