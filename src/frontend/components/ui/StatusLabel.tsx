"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';

export type StatusState = 'needs-you' | 'working' | 'paused' | 'done' | 'failed';

/** Plain text: a page that wants changes announced puts one live region around what matters, not one per row. */
export interface StatusLabelProps {
  state: StatusState;
  label: string;
  detail?: React.ReactNode;
}

const statusStyle: Record<StatusState, { symbol: string; color: string }> = {
  'needs-you': { symbol: '!', color: 'warning.main' },
  working: { symbol: '●', color: 'primary.dark' },
  paused: { symbol: 'Ⅱ', color: 'text.secondary' },
  done: { symbol: '✓', color: 'success.main' },
  failed: { symbol: '×', color: 'error.main' },
};

export default function StatusLabel({ state, label, detail }: StatusLabelProps) {
  const { symbol, color } = statusStyle[state];
  return (
    <Typography component="span" variant="body2" sx={{ minWidth: 0, color, overflowWrap: 'anywhere' }}>
      <Box component="span" aria-hidden="true" sx={{ mr: 0.75, fontWeight: 640 }}>{symbol}</Box>
      <Box component="span" sx={{ fontWeight: 570 }}>{label}</Box>
      {detail ? <Box component="span" sx={{ ml: 0.75, color: 'text.secondary' }}>{detail}</Box> : null}
    </Typography>
  );
}
