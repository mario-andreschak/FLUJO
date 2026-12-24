"use client";

import React from 'react';
import { Alert, Typography } from '@mui/material';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { RuntimeEnvironmentDefinition } from '@/shared/runtimeEnvironment';
import { request, useReading } from './api';
import { TextRow } from './SavedRow';

const ADDRESS = '/api/runtime-environment';

interface RuntimeEnvironment {
  definitions: RuntimeEnvironmentDefinition[];
  configured: Record<string, string>;
  active: Record<string, string>;
  file: string;
  restartRequired: boolean;
}

/** Where and how FLUJO runs. Whoever set it up on a server may need this. */
export default function RuntimeEnvironmentSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  return (
    <Fold title={t('settings.runtimeEnv.open')} defaultOpen={open}>
      <Values />
    </Fold>
  );
}

function Values() {
  const { t } = useI18n();
  const { value: environment, readAgain } = useReading<RuntimeEnvironment>(ADDRESS);
  if (!environment) return null;
  const { definitions, configured, active, file, restartRequired } = environment;
  return (
    <>
      <Typography color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{t('settings.runtimeEnv.help', { file })}</Typography>
      {restartRequired && <Alert severity="info" sx={{ mt: 1 }}>{t('settings.runtimeEnv.restartRequired')}</Alert>}
      {definitions.map(({ name, description, sensitive }) => (
        <TextRow
          key={name}
          name={name}
          label={name}
          description={description}
          type={sensitive ? 'password' : 'text'}
          placeholder={active[name]}
          stored={configured[name] ?? ''}
          save={async (value) => {
            await request(ADDRESS, 'PATCH', { name, value, page: window.location.origin });
            await readAgain();
          }}
        />
      ))}
    </>
  );
}
