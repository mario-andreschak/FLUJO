"use client";

import React from 'react';
import { Alert, Typography } from '@mui/material';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { RUNTIME_ENVIRONMENT_DEFINITIONS } from '@/shared/runtimeEnvironment';
import { TextRow } from './SavedRow';
import type { SectionProps } from './sections';

const ADDRESS = '/api/runtime-environment';

interface RuntimeEnvironment {
  configured: Record<string, string>;
  active: Record<string, string>;
  file: string;
  restartRequired: boolean;
}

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
  const reading = useReading<RuntimeEnvironment>(ADDRESS);
  const values = RUNTIME_ENVIRONMENT_DEFINITIONS.map(({ name, sensitive }) => ({ name, sensitive, help: t(`settings.start.${name}`) }));
  const found = matches ? values.filter(({ name, help }) => matches(`${name} ${help}`)) : [];
  return (
    <WhenRead from={reading}>
      {({ configured, active, file, restartRequired }) => (
        <>
          <Typography color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{t('settings.runtimeEnv.help', { file })}</Typography>
          {restartRequired && <Alert severity="info" sx={{ mt: 1 }}>{t('settings.runtimeEnv.restartRequired')}</Alert>}
          {(found.length > 0 ? found : values).map(({ name, sensitive, help }) => (
            <TextRow
              key={name}
              name={name}
              label={name}
              description={help}
              type={sensitive ? 'password' : 'text'}
              placeholder={active[name]}
              stored={configured[name] ?? ''}
              save={async (value) => {
                await request(ADDRESS, 'PATCH', { name, value, page: window.location.origin });
                await reading.readAgain();
              }}
            />
          ))}
        </>
      )}
    </WhenRead>
  );
}
