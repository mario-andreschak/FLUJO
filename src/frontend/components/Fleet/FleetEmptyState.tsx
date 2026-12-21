'use client';

import React, { useId } from 'react';
import { Box, ButtonBase, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import AddLinkRounded from '@mui/icons-material/AddLinkRounded';
import CloudRounded from '@mui/icons-material/CloudRounded';
import ShareRounded from '@mui/icons-material/ShareRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { AddMachineMode } from './AddMachineDialog';

export interface FleetEmptyStateProps {
  onChoose: (mode: AddMachineMode) => void;
  /** A panel takes the right side of the map: the choices stack in one column. */
  narrow?: boolean;
}

const CHOICES: Array<{ mode: AddMachineMode; title: TranslationKey; body: TranslationKey; icon: React.ReactNode; color: string }> = [
  { mode: 'invite', title: 'fleet.empty.inviteTitle', body: 'fleet.empty.inviteBody', icon: <ShareRounded />, color: '#8b7cff' },
  { mode: 'link', title: 'fleet.empty.linkTitle', body: 'fleet.empty.linkBody', icon: <AddLinkRounded />, color: '#31d2ed' },
  { mode: 'cloud', title: 'fleet.empty.cloudTitle', body: 'fleet.empty.cloudBody', icon: <CloudRounded />, color: '#7fee64' },
];

/** Shown over the starry map while this FLUJO is alone: two sentences and the three ways to add a machine. */
export default function FleetEmptyState({ onChoose, narrow = false }: FleetEmptyStateProps) {
  const { t } = useI18n();
  const choiceId = useId();
  const sized = <T,>(small: T, large: T) => (narrow ? small : { xs: small, md: large });
  return (
    <Stack
      component="section"
      aria-labelledby="fleet-empty-title"
      data-testid="fleet-empty"
      data-layout={narrow ? 'narrow' : 'wide'}
      spacing={narrow ? 2.5 : { xs: 2.5, sm: 3.5 }}
      sx={{ alignItems: 'center', textAlign: 'center', px: { xs: 2, sm: 4 }, py: narrow ? 3 : { xs: 3, sm: 5 }, maxWidth: 980, mx: 'auto', color: '#eef0ff' }}
    >
      <Box>
        <Typography
          id="fleet-empty-title"
          variant="h3"
          component="h2"
          sx={{
            fontWeight: 850,
            letterSpacing: '-0.02em',
            fontSize: narrow ? { xs: '1.9rem', lg: '2.2rem' } : { xs: '1.9rem', sm: '2.6rem', md: '3rem' },
            background: 'linear-gradient(120deg, #ffffff 10%, #c4b5fd 55%, #67e8f9 95%)',
            backgroundClip: 'text',
            WebkitBackgroundClip: 'text',
            color: 'transparent',
            textShadow: 'none',
          }}
        >
          {t('fleet.empty.title')}
        </Typography>
        <Typography sx={{ mt: 1.5, maxWidth: 620, mx: 'auto', color: alpha('#eef0ff', 0.78), fontSize: { xs: '1rem', sm: '1.12rem' }, lineHeight: 1.6 }}>
          {t('fleet.empty.body')}
        </Typography>
      </Box>
      <Box sx={{ display: 'grid', gridTemplateColumns: narrow ? '1fr' : { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: { xs: 1.25, sm: 2 }, width: '100%' }}>
        {CHOICES.map((choice) => (
          <ButtonBase
            key={choice.mode}
            onClick={() => onChoose(choice.mode)}
            aria-labelledby={`${choiceId}-${choice.mode}-title`}
            aria-describedby={`${choiceId}-${choice.mode}-body`}
            sx={{
              display: 'flex',
              flexDirection: sized('row', 'column'),
              alignItems: sized('center', 'flex-start'),
              textAlign: 'left',
              gap: sized(1.5, 1.25),
              p: sized(1.75, 2.5),
              borderRadius: 4,
              color: '#eef0ff',
              border: `1px solid ${alpha(choice.color, 0.4)}`,
              background: `linear-gradient(160deg, ${alpha(choice.color, 0.22)}, ${alpha('#0b1030', 0.55)} 70%)`,
              backdropFilter: 'blur(10px)',
              boxShadow: `0 12px 40px ${alpha('#000', 0.35)}, inset 0 1px 0 ${alpha('#fff', 0.08)}`,
              transition: 'transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease',
              '&:hover, &.Mui-focusVisible': {
                transform: 'translateY(-3px)',
                borderColor: choice.color,
                boxShadow: `0 16px 48px ${alpha(choice.color, 0.35)}, inset 0 1px 0 ${alpha('#fff', 0.12)}`,
              },
              '@media (prefers-reduced-motion: reduce)': { transition: 'none', '&:hover': { transform: 'none' } },
            }}
          >
            <Box
              aria-hidden="true"
              sx={{
                width: sized(44, 52),
                height: sized(44, 52),
                flexShrink: 0,
                borderRadius: '16px',
                display: 'grid',
                placeItems: 'center',
                color: '#0b1030',
                background: `radial-gradient(circle at 30% 25%, #ffffff, ${choice.color} 75%)`,
                boxShadow: `0 0 24px ${alpha(choice.color, 0.6)}`,
                '& svg': { fontSize: sized(24, 28) },
              }}
            >
              {choice.icon}
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography id={`${choiceId}-${choice.mode}-title`} sx={{ fontWeight: 800, fontSize: sized('1.02rem', '1.15rem') }}>{t(choice.title)}</Typography>
              <Typography id={`${choiceId}-${choice.mode}-body`} sx={{ color: alpha('#eef0ff', 0.72), fontSize: '0.88rem', lineHeight: 1.5, mt: 0.25 }}>{t(choice.body)}</Typography>
            </Box>
          </ButtonBase>
        ))}
      </Box>
    </Stack>
  );
}
