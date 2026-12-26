"use client";

import React from 'react';
import { Stack, Typography } from '@mui/material';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { problemWith } from '@/shared/runtimeEnvironment';
import { TextRow } from './SavedRow';
import { USUAL_START, useSaveStartValue, useStartValues, useValueWords } from './useStartValues';

const PORT = 'FLUJO_PORT';

/** The number behind the name of the computer in the address of FLUJO. */
export default function AddressSettings() {
  const { t } = useI18n();
  const reading = useStartValues();
  const saveValue = useSaveStartValue();
  const wordsOf = useValueWords();
  return (
    <WhenRead from={reading} usually={USUAL_START}>
      {({ configured, isWindows, start: { port, given, waiting } }) => (
        <>
          <Typography sx={{ overflowWrap: 'anywhere', mb: 1.5 }}>{t('settings.address.now', { address: `http://localhost:${port}` })}</Typography>
          {given.includes(PORT) ? <Typography color="textSecondary">{t('settings.setByAdministrator')}</Typography> : (
            <TextRow
              name={PORT}
              label={t('settings.address.port')}
              description={t('settings.address.port.help')}
              placeholder={port}
              stored={configured[PORT] ?? ''}
              problemOf={(value) => wordsOf(problemWith(PORT, value, isWindows))}
              save={(value) => saveValue(PORT, value)}
            />
          )}
          {waiting.includes(PORT) && <Stack sx={{ my: 2 }}><StartAgain why={t('settings.address.waiting')} /></Stack>}
        </>
      )}
    </WhenRead>
  );
}
