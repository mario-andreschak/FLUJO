"use client";

import React from 'react';
import { Box } from '@mui/material';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTour } from '@/frontend/contexts/TourContext';
import type { TranslationKey } from '@/frontend/i18n';

/** The walk through the app, and the longer one with something to do. */
export default function TourRows() {
  const { t } = useI18n();
  const {
    startTour, canStartTour, startBigTutorial, resumeBigTutorial, restartBigTutorial, bigTutorialProgress, isBigTutorialActive,
  } = useTour();
  const { status } = bigTutorialProgress;
  const actions: Partial<Record<typeof status, TranslationKey>> = {
    paused: 'tour.big.settings.continue',
    completed: 'tour.big.settings.replay',
  };
  return (
    <>
      <SettingRow label={t('help.tour.short')} description={t('settings.onboarding.description')}>
        {({ labelId, descriptionId }) => (
          <QuietButton aria-describedby={`${labelId} ${descriptionId}`} disabled={!canStartTour} onClick={startTour}>{t('help.tour.start')}</QuietButton>
        )}
      </SettingRow>
      <SettingRow label={t('tour.big.stage')} description={t('tour.big.settings.description')}>
        {({ labelId, descriptionId }) => (
          <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
            <QuietButton
              aria-describedby={`${labelId} ${descriptionId}`}
              disabled={isBigTutorialActive}
              onClick={status === 'paused' ? resumeBigTutorial : startBigTutorial}
            >
              {t(isBigTutorialActive ? 'tour.big.settings.running' : actions[status] ?? 'tour.big.settings.start')}
            </QuietButton>
            {status === 'paused' && !isBigTutorialActive && (
              <QuietButton onClick={() => void restartBigTutorial()}>{t('tour.big.settings.restart')}</QuietButton>
            )}
          </Box>
        )}
      </SettingRow>
    </>
  );
}
