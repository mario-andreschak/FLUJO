'use client';

import React from 'react';
import { Box, Typography } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import { useI18n } from '@/frontend/contexts/I18nContext';

export function fingerprintWords(fingerprint: string): string[] {
  return fingerprint.split(/[\s\-·,]+/).map((word) => word.trim()).filter(Boolean);
}

/** A big word's size in a row of four, smaller for longer words so none breaks in the middle. */
export function largeWordSize(word: string): string {
  if (word.length <= 6) return '1.35rem';
  if (word.length <= 8) return '1.1rem';
  return '0.95rem';
}

/** The four words both machines show while pairing, big enough to compare across a room. */
export default function FingerprintWords({ fingerprint, size = 'large' }: { fingerprint: string; size?: 'large' | 'small' }) {
  const { t } = useI18n();
  const theme = useTheme();
  const words = fingerprintWords(fingerprint);
  const large = size === 'large';
  return (
    <Box
      role="group"
      aria-label={t('fleet.words.label', { words: words.join(' ') })}
      data-testid="fleet-fingerprint"
      sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: `repeat(${Math.max(1, Math.min(4, words.length))}, 1fr)` }, gap: 1 }}
    >
      {words.map((word, index) => (
        <Box
          key={`${index}:${word}`}
          sx={{
            borderRadius: 2.5,
            px: 1.25,
            py: large ? 1.25 : 0.6,
            textAlign: 'center',
            border: '1px solid',
            borderColor: alpha(theme.palette.primary.main, 0.35),
            background: `linear-gradient(160deg, ${alpha(theme.palette.primary.main, 0.16)}, ${alpha(theme.palette.secondary.main, 0.08)})`,
          }}
        >
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.62rem', fontWeight: 700 }}>{index + 1}</Typography>
          <Typography sx={{ fontWeight: 800, fontSize: large ? { xs: '1.15rem', sm: largeWordSize(word) } : '0.95rem', letterSpacing: '0.01em', overflowWrap: 'anywhere' }}>{word}</Typography>
        </Box>
      ))}
    </Box>
  );
}
