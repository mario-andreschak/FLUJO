'use client';

import { Box, Typography } from '@mui/material';
import { StatusLabel } from '@/frontend/components/ui';
import type { Shown } from './automationState';

/** What it does now and, below it, why or how it went last time. */
export default function StateText({ shown: { state, text, detail }, align = 'right' }: { shown: Shown; align?: 'left' | 'right' }) {
  return (
    <Box sx={{ textAlign: { sm: align }, minWidth: 0, maxWidth: { sm: '50%' }, ...(align === 'left' ? { maxWidth: 'none' } : {}) }}>
      {state ? <StatusLabel state={state} label={text} /> : <Typography component="span" variant="body2" color="textSecondary">{text}</Typography>}
      {detail && (
        <Typography component="span" variant="body2" color={state === 'failed' ? 'error' : 'textSecondary'} sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {detail}
        </Typography>
      )}
    </Box>
  );
}
