"use client";

import React from 'react';
import { Box, CircularProgress, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';

/** In place of a part that has not been read yet. */
export default function PartWaits({ part: { failure, readAgain } }: { part: Pick<Reading<object>, 'failure' | 'readAgain'> }) {
  const { t } = useI18n();
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1, py: 6 }}>
      {failure === undefined ? <CircularProgress size={24} aria-label={t('agentPage.loading')} /> : (
        <>
          <Typography color="textSecondary">{t('agentPage.loadFailedHelp')}</Typography>
          <QuietButton onClick={() => void readAgain()}>{t('ui.tryAgain')}</QuietButton>
        </>
      )}
    </Box>
  );
}
