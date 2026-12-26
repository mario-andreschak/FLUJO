"use client";

import React, { useState } from 'react';
import { Typography } from '@mui/material';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { Fold, LongList } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { namedInWords } from '@/frontend/utils/shippedApps';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { EarlierAppValues } from './EarlierValues';
import { SwitchRow } from './SavedRow';
import type { SectionProps } from './sections';

export const APPS = '/api/mcp/servers';

/** So few that folding them away would only cost a click. */
const FEW = 10;

export interface App {
  name: string;
  shownName?: string;
  alwaysOn?: boolean;
  disabled?: boolean;
  source?: MCPServerConfig['source'];
}

export const appNameOf = (app: App) => namedInWords(app).shownName || app.name;

/** Apps close when nobody uses them and start again when they are needed, except the ones kept ready here. */
export default function AppsKeptReadySettings(props: Omit<SectionProps, 'open'>) {
  const reading = useReading<App[]>(APPS);
  return (
    <>
      <WhenRead from={reading}>{(apps) => <Apps {...props} apps={apps} show={reading.show} />}</WhenRead>
      <EarlierAppValues />
    </>
  );
}

function Apps({ apps, show, matches }: { apps: App[]; show: Reading<App[]>['show'] } & Omit<SectionProps, 'open'>) {
  const { t, formatNumber } = useI18n();
  // A switch stays where it is while the person uses it.
  const [keptAtFirst] = useState(() => new Set(apps.filter(({ alwaysOn }) => alwaysOn).map(({ name }) => name)));
  const inUse = apps.filter(({ disabled }) => !disabled).toSorted((one, other) => appNameOf(one).localeCompare(appNameOf(other)));
  if (inUse.length === 0) return <Typography color="textSecondary">{t('settings.appsKeptReady.none')}</Typography>;

  const rows = (some: App[], label: string) => (
    <LongList items={some} itemKey={({ name }) => name} label={label}>
      {(app) => (
        <SwitchRow
          name={`kept-ready/${app.name}`}
          label={appNameOf(app)}
          stored={app.alwaysOn === true}
          save={async (alwaysOn) => {
            await request(`${APPS}/${encodeURIComponent(app.name)}`, 'PUT', { alwaysOn });
            show((now) => now.map((one) => (one.name === app.name ? { ...one, alwaysOn } : one)));
          }}
        />
      )}
    </LongList>
  );

  const found = matches ? inUse.filter((app) => matches(appNameOf(app))) : [];
  if (found.length > 0) return rows(found, t('settings.appsKeptReady.title'));
  const kept = inUse.filter(({ name }) => keptAtFirst.has(name));
  const others = inUse.filter(({ name }) => !keptAtFirst.has(name));
  const othersTitle = t('settings.appsKeptReady.others', { count: formatNumber(others.length) });
  return (
    <>
      {kept.length > 0 && rows(kept, t('settings.appsKeptReady.title'))}
      {others.length > 0 && <Fold title={othersTitle} defaultOpen={others.length <= FEW}>{rows(others, othersTitle)}</Fold>}
    </>
  );
}
