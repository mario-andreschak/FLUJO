'use client';

import { Box, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';

export function fingerprintWords(fingerprint: string): string[] {
  return fingerprint.split(/[\s\-·,]+/).map((word) => word.trim()).filter(Boolean);
}

/** The four words both machines show while they are linked, big enough to compare across a room. */
export default function FingerprintWords({ fingerprint }: { fingerprint: string }) {
  const { t } = useI18n();
  const words = fingerprintWords(fingerprint);
  return (
    <Box
      role="group"
      aria-label={t('fleet.words.label', { words: words.join(' ') })}
      data-testid="fleet-fingerprint"
      sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', columnGap: 3, rowGap: 0.5, p: 2, borderRadius: 1, bgcolor: 'action.hover' }}
    >
      {words.map((word, index) => (
        <Typography key={`${index}:${word}`} component="span" variant="h1" sx={{ overflowWrap: 'anywhere' }}>{word}</Typography>
      ))}
    </Box>
  );
}
