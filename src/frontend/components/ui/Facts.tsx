"use client";

import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

export interface Fact { label: ReactNode; value: ReactNode }

/** Names and their values, one per line. */
export default function Facts({ facts }: { facts: readonly (Fact | false | undefined)[] }) {
  return (
    <Box component="dl" sx={{ m: 0 }}>
      {facts.map((fact, index) => fact && (
        <Box key={index} sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, py: 0.5 }}>
          <Typography component="dt" variant="body2" color="textSecondary" sx={{ flex: '0 0 128px' }}>{fact.label}</Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, flex: '1 1 180px', overflowWrap: 'anywhere' }}>{fact.value}</Typography>
        </Box>
      ))}
    </Box>
  );
}
