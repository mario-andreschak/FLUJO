'use client';

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import type { MachineChangeValue } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { differingLines, fieldName, valueText } from './changeWords';

export const TEXT_BOX = {
  m: 0, p: 1, borderRadius: 1.5, bgcolor: 'action.hover', typography: 'caption', fontFamily: 'var(--font-geist-mono), ui-monospace, monospace', fontVariantLigatures: 'none',
  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto',
} as const;

/** One value that differs: what it was and what it is now. */
export default function ValueDifference({ value }: { value: MachineChangeValue }) {
  const { t } = useI18n();
  const shown = differingLines(value);
  const title = [value.step, fieldName(value.field, t)].filter(Boolean).join(' · ');
  return (
    <Box role="group" aria-label={title}>
      <Typography variant="body2" sx={{ fontWeight: 700, mb: 0.5, overflowWrap: 'anywhere' }}>{title}</Typography>
      <Stack spacing={1}>
        {([['machineChange.before', shown.before], ['machineChange.now', shown.after]] as const).map(([label, text]) => (
          <Box key={label} sx={{ minWidth: 0 }}>
            <Typography variant="caption" color="text.secondary">{t(label)}</Typography>
            <Box component="pre" sx={TEXT_BOX}>{valueText(text, t)}</Box>
          </Box>
        ))}
      </Stack>
    </Box>
  );
}
