"use client";

import React, { useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { request, useReading } from './Settings/api';

const ADDRESS = '/api/telemetry/daily-active';

/** Says once, before anything is sent, that FLUJO counts how many people use it. For the start page. */
export default function UsageSignalNotice() {
  const { settings, settingsHydrated, updateSettings } = useStorage();
  const { t } = useI18n();
  const [isClosed, setIsClosed] = useState(false);
  const { value } = useReading<{ told: boolean }>(`${ADDRESS}/notice`);
  const isShown = settingsHydrated && value?.told === false && settings.telemetry?.enabled !== false && !isClosed;

  useEffect(() => {
    if (isShown) request(`${ADDRESS}/notice`, 'POST').catch(() => undefined);
  }, [isShown]);

  if (!isShown) return null;
  return (
    <Box
      component="section"
      aria-label={t('usageSignal.title')}
      sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, px: 2, py: 1, borderRadius: 1.25, bgcolor: 'var(--sunken)' }}
    >
      <Typography variant="body2" sx={{ flex: '1 1 320px', minWidth: 0 }}>{t('usageSignal.text')}</Typography>
      <QuietButton onClick={() => setIsClosed(true)}>{t('usageSignal.fine')}</QuietButton>
      <QuietButton onClick={() => void updateSettings({ ...settings, telemetry: { ...settings.telemetry, enabled: false } })}>
        {t('usageSignal.turnOff')}
      </QuietButton>
    </Box>
  );
}
