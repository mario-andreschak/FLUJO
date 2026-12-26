"use client";

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import CopyByHand from '@/frontend/components/shared/CopyByHand';
import { SavedColours } from '@/frontend/contexts/ThemeContext';

/** A page that stands before FLUJO: one thing to know or to do, in the colours this browser remembers. */
export default function Door({ title, isNews = false, children }: { title: string; isNews?: boolean; children?: ReactNode }) {
  return (
    <SavedColours>
      <Box component="main" role={isNews ? 'alert' : undefined} sx={{ display: 'flex', minHeight: '100dvh', p: 3, overflowWrap: 'anywhere' }}>
        <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 440, m: 'auto' }}>
          <Typography component="h1" variant="h2">{title}</Typography>
          {children}
        </Stack>
      </Box>
      <CopyByHand />
    </SavedColours>
  );
}
