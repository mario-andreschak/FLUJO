"use client";

import React, { useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useNotSavedWords } from '@/frontend/hooks/useRefusalWords';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { request } from '@/frontend/utils/request';

const ADDRESS = '/api/telemetry/daily-active';

/** Says once, before anything is sent, that FLUJO counts how many people use it. For the start page. */
export default function UsageSignalNotice() {
  const { settings, settingsHydrated, updateSettings } = useStorage();
  const { t } = useI18n();
  const notSaved = useNotSavedWords();
  const [isClosed, setIsClosed] = useState(false);
  const { value } = useReading<{ told: boolean }>(`${ADDRESS}/notice`);
  const isCounted = useSavedValue('settings/usage-signal', settings.telemetry?.enabled !== false, (enabled) => (
    updateSettings((now) => ({ ...now, telemetry: { ...now.telemetry, enabled } }))
  ));
  const isShown = settingsHydrated && value?.told === false && !isClosed && (isCounted.value || Boolean(isCounted.failure));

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
      <Typography variant="body2" role={isCounted.failure ? 'alert' : undefined} sx={{ flex: '1 1 320px', minWidth: 0 }}>{isCounted.failure ? notSaved(isCounted.failure) : t('usageSignal.text')}</Typography>
      <QuietButton onClick={() => setIsClosed(true)}>{t('usageSignal.fine')}</QuietButton>
      {isCounted.value && (
        <QuietButton
          onClick={() => {
            isCounted.change(false);
            isCounted.flush();
          }}
        >
          {t('usageSignal.turnOff')}
        </QuietButton>
      )}
    </Box>
  );
}
