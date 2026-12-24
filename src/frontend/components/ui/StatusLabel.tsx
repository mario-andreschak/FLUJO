"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';

export type StatusState = 'needs-you' | 'working' | 'paused' | 'done' | 'failed';

export interface StatusLabelProps {
  state: StatusState;
  label: string;
  detail?: React.ReactNode;
}

const statusStyle: Record<StatusState, { symbol: string; color: string }> = {
  'needs-you': { symbol: '!', color: 'warning.main' },
  working: { symbol: '●', color: 'primary.main' },
  paused: { symbol: 'Ⅱ', color: 'text.secondary' },
  done: { symbol: '✓', color: 'success.main' },
  failed: { symbol: '×', color: 'error.main' },
};

export default function StatusLabel({ state, label, detail }: StatusLabelProps) {
  const style = statusStyle[state];
  return (
    <Box
      component="span"
      role="status"
      aria-label={label}
      sx={{ display: 'inline-flex', alignItems: 'baseline', gap: 0.75, minWidth: 0, color: style.color }}
    >
      <Box component="span" aria-hidden="true" sx={{ flexShrink: 0, fontWeight: 640 }}>
        {style.symbol}
      </Box>
      <Typography component="span" variant="body2" sx={{ color: 'inherit', fontWeight: 570 }}>
        {label}
      </Typography>
      {detail ? (
        <Typography component="span" variant="body2" color="text.secondary">
          {detail}
        </Typography>
      ) : null}
    </Box>
  );
}
