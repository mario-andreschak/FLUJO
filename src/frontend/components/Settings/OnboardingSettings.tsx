"use client";

import React from 'react';
import { Box, Button, Divider, Stack, Typography } from '@mui/material';
import SchoolIcon from '@mui/icons-material/School';
import PublicRoundedIcon from '@mui/icons-material/PublicRounded';
import { useTour } from '@/frontend/contexts/TourContext';
import { useI18n } from '@/frontend/contexts/I18nContext';

export default function OnboardingSettings() {
  const {
    startTour,
    canStartTour,
    startBigTutorial,
    resumeBigTutorial,
    restartBigTutorial,
    bigTutorialProgress,
    isBigTutorialActive,
  } = useTour();
  const { t } = useI18n();

  return (
    <Box sx={{ p: 2 }}>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {t('settings.onboarding.description')}
      </Typography>
      <Stack spacing={2} sx={{ alignItems: "flex-start" }}>
        <Button variant="outlined" startIcon={<SchoolIcon />} onClick={startTour} disabled={!canStartTour}>
          {t('settings.onboarding.replay')}
        </Button>

        <Divider flexItem />

        <Box>
          <Typography variant="subtitle2" sx={{ fontWeight: 800 }} gutterBottom>
            {t('tour.big.stage')}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {t('tour.big.settings.description')}
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: "flex-start" }}>
            <Button
              variant="contained"
              startIcon={<PublicRoundedIcon />}
              disabled={isBigTutorialActive}
              onClick={bigTutorialProgress.status === 'paused' ? resumeBigTutorial : startBigTutorial}
            >
              {isBigTutorialActive
                ? t('tour.big.settings.running')
                : bigTutorialProgress.status === 'paused'
                  ? t('tour.big.settings.continue')
                  : bigTutorialProgress.status === 'completed'
                    ? t('tour.big.settings.replay')
                    : t('tour.big.settings.start')}
            </Button>
            <Button
              variant="outlined"
              disabled={isBigTutorialActive}
              onClick={() => void restartBigTutorial()}
            >
              {t('tour.big.settings.restart')}
            </Button>
          </Stack>
        </Box>
      </Stack>
    </Box>
  );
}
