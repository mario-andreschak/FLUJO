"use client";

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton from './QuietButton';

export interface ChosenBarProps {
  count: number;
  /** Chooses everything the list shows. Missing when all of it is chosen. */
  onAll?: () => void;
  /** What can be done with all chosen ones. Shown as soon as one is chosen. */
  children: React.ReactNode;
  onDone: () => void;
}

/** Stays at the bottom of a list while a person chooses several. */
export default function ChosenBar({ count, onAll, children, onDone }: ChosenBarProps) {
  const { t, tp } = useI18n();
  return (
    <Stack
      role="toolbar"
      aria-label={t('ui.list.chosenBar')}
      direction="row"
      useFlexGap
      spacing={0.5}
      sx={{ position: 'sticky', bottom: 0, zIndex: 1, flexWrap: 'wrap', alignItems: 'center', py: 1, px: 2, bgcolor: 'background.default', borderTop: 1, borderColor: 'divider' }}
    >
      <Typography role="status">{count ? tp('ui.list.chosen', count) : t('ui.list.chooseSome')}</Typography>
      {onAll && <QuietButton onClick={onAll}>{t('ui.list.chooseAll')}</QuietButton>}
      <Box sx={{ flex: 1 }} />
      {count > 0 ? children : null}
      <QuietButton onClick={onDone}>{t('ui.list.chosenDone')}</QuietButton>
    </Stack>
  );
}
