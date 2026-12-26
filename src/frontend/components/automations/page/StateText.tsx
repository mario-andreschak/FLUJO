'use client';

import { Box, Typography } from '@mui/material';
import { StatusLabel } from '@/frontend/components/ui';
import type { Shown } from './automationState';

/** What it does now and why, and in grey below it the next start and how it went last time. */
export default function StateText({ shown: { state, text, detail, next, last } }: { shown: Shown }) {
  const below = [next, last].filter(Boolean).join(' · ');
  return (
    <Box sx={{ minWidth: 0 }}>
      {state ? <StatusLabel state={state} label={text} /> : <Typography component="span" variant="body2" color="textSecondary">{text}</Typography>}
      {detail && (
        <Typography component="span" variant="body2" color={state === 'failed' ? 'error' : 'textSecondary'} sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {detail}
        </Typography>
      )}
      {below && (
        <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {below}
        </Typography>
      )}
    </Box>
  );
}
