'use client';

import React from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { alpha, keyframes, useTheme } from '@mui/material/styles';
import CelebrationRounded from '@mui/icons-material/CelebrationRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FingerprintWords from './FingerprintWords';

export interface JoinedMachine {
  machineId: string;
  name: string;
  /** The four words the other machine's invite showed, when they could not be compared before linking. */
  words?: string;
}

const rise = keyframes`
  0% { transform: scale(0.4) rotate(-12deg); opacity: 0; }
  60% { transform: scale(1.12) rotate(4deg); opacity: 1; }
  100% { transform: scale(1) rotate(0); opacity: 1; }
`;
const ring = keyframes`
  0% { transform: scale(0.6); opacity: 0.8; }
  100% { transform: scale(2.4); opacity: 0; }
`;

/** The moment a machine joins: a short burst, its name, and (when needed) the four words to compare. */
export default function Celebration({ joined, onSee }: { joined: JoinedMachine; onSee: () => void }) {
  const { t } = useI18n();
  const theme = useTheme();
  return (
    <Stack spacing={2} sx={{ alignItems: 'center', textAlign: 'center', py: { xs: 4, sm: 5 } }} role="status" data-testid="fleet-joined">
      <Box sx={{ position: 'relative', width: 120, height: 120, display: 'grid', placeItems: 'center' }}>
        {[0, 1].map((index) => (
          <Box
            key={index}
            aria-hidden="true"
            sx={{
              position: 'absolute',
              inset: 20,
              borderRadius: '50%',
              border: `2px solid ${alpha(theme.palette.secondary.main, 0.7)}`,
              animation: `${ring} 1.8s ease-out ${index * 0.6}s infinite`,
              '@media (prefers-reduced-motion: reduce)': { animation: 'none', opacity: 0.3 },
            }}
          />
        ))}
        <Box
          sx={{
            width: 88,
            height: 88,
            borderRadius: '50%',
            display: 'grid',
            placeItems: 'center',
            background: `radial-gradient(circle at 35% 30%, ${theme.palette.secondary.light}, ${theme.palette.primary.main} 70%)`,
            boxShadow: `0 0 40px ${alpha(theme.palette.primary.main, 0.6)}`,
            animation: `${rise} 700ms cubic-bezier(.2,.9,.3,1.2) both`,
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        >
          <CelebrationRounded sx={{ fontSize: 44, color: '#fff' }} />
        </Box>
      </Box>
      <Typography variant="h5" component="p" sx={{ fontWeight: 800 }}>{t('fleet.joined.title', { name: joined.name })}</Typography>
      <Typography variant="body1" color="text.secondary" sx={{ maxWidth: 420 }}>{t('fleet.joined.body')}</Typography>
      {joined.words && (
        <Box sx={{ width: '100%', maxWidth: 520, textAlign: 'left', border: 1, borderColor: 'divider', borderRadius: 3, p: 2 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 1 }}>{t('fleet.joined.compare')}</Typography>
          <FingerprintWords fingerprint={joined.words} />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{t('fleet.joined.mismatch')}</Typography>
        </Box>
      )}
      <Button variant="contained" size="large" onClick={onSee} sx={{ fontWeight: 780, borderRadius: 2.5, px: 3 }}>{t('fleet.joined.see')}</Button>
    </Stack>
  );
}
