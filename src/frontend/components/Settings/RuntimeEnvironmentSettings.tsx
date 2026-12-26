"use client";

import React from 'react';
import { Stack, Typography } from '@mui/material';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import { problemWith, RUNTIME_ENVIRONMENT_DEFINITIONS } from '@/shared/runtimeEnvironment';
import { TextRow } from './SavedRow';
import type { SectionProps } from './sections';
import { useSaveStartValue, useStartValues, useValueWords } from './useStartValues';

/** Where and how FLUJO runs. Whoever set it up on a server may need this. */
export default function RuntimeEnvironmentSettings({ open, matches }: SectionProps) {
  const { t } = useI18n();
  return (
    <Fold title={t('settings.runtimeEnv.open')} defaultOpen={open}>
      <Values matches={matches} />
    </Fold>
  );
}

function Values({ matches }: Pick<SectionProps, 'matches'>) {
  const { t } = useI18n();
  const reading = useStartValues();
  const saveValue = useSaveStartValue();
  const wordsOf = useValueWords();
  const values = RUNTIME_ENVIRONMENT_DEFINITIONS.map(({ name, sensitive }) => ({ name, sensitive, help: t(`settings.start.${name}`) }));
  const found = matches ? values.filter(({ name, help }) => matches(`${name} ${help}`)) : [];
  return (
    <WhenRead from={reading}>
      {({ configured, active, file, isWindows, start }) => (
        <>
          <Typography color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{t('settings.runtimeEnv.help', { file })}</Typography>
          {start.waiting.length > 0 && <Stack sx={{ my: 2 }}><StartAgain why={t('settings.runtimeEnv.restartRequired')} /></Stack>}
          {(found.length > 0 ? found : values).map(({ name, sensitive, help }) => (
            <TextRow
              key={name}
              name={name}
              label={name}
              description={help}
              type={sensitive ? 'password' : 'text'}
              placeholder={active[name]}
              stored={configured[name] ?? ''}
              problemOf={(value) => wordsOf(problemWith(name, value, isWindows))}
              save={(value) => saveValue(name, value)}
            />
          ))}
        </>
      )}
    </WhenRead>
  );
}
