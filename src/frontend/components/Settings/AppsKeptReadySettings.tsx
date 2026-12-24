"use client";

import React from 'react';
import { Typography } from '@mui/material';
import { LongList } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request, useReading } from './api';
import { SwitchRow } from './SavedRow';

interface App {
  name: string;
  shownName?: string;
  alwaysOn?: boolean;
  disabled?: boolean;
}

/** Apps close when nobody uses them and start again when they are needed, except the ones kept ready here. */
export default function AppsKeptReadySettings() {
  const { t } = useI18n();
  const { value, show } = useReading<App[]>('/api/mcp/servers');
  if (!value) return null;
  const apps = value.filter(({ disabled }) => !disabled);
  if (apps.length === 0) return <Typography color="textSecondary">{t('settings.appsKeptReady.none')}</Typography>;
  return (
    <LongList items={apps} itemKey={({ name }) => name} label={t('settings.appsKeptReady.title')}>
      {({ name, shownName, alwaysOn }) => (
        <SwitchRow
          name={`kept-ready/${name}`}
          label={shownName || name}
          stored={alwaysOn === true}
          save={async (isKept) => {
            await request(`/api/mcp/servers/${encodeURIComponent(name)}`, 'PUT', { alwaysOn: isKept });
            show(value.map((app) => (app.name === name ? { ...app, alwaysOn: isKept } : app)));
          }}
        />
      )}
    </LongList>
  );
}
