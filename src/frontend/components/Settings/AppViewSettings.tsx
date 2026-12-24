"use client";

import React from 'react';
import { LongList, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { request, useReading } from './api';
import { ChoiceRow, SwitchRow } from './SavedRow';

const ADDRESS = '/api/mcp/app-consent';
const ASK_AGAIN = 'ask';

interface Decision {
  serverName: string;
  uri: string;
  decision: 'allow-once' | 'allow-always' | 'deny-always';
}

const keyOf = ({ serverName, uri }: Decision) => `${serverName} ${uri}`;

/** What was decided for the views of each app. */
function Decisions() {
  const { t } = useI18n();
  const { value, readAgain } = useReading<{ entries?: Decision[] }>(`${ADDRESS}?manage=true`);
  const entries = value?.entries ?? [];
  const save = async ({ serverName, uri }: Decision, decision: string) => {
    if (decision === ASK_AGAIN) await request(`${ADDRESS}?${new URLSearchParams({ serverName, uri })}`, 'DELETE');
    else await request(ADDRESS, 'POST', { serverName, uri, decision });
    await readAgain();
  };
  if (value && entries.length === 0) {
    return <SettingRow label={t('settings.appViews.decisions')} description={t('settings.appViews.none')}>{() => null}</SettingRow>;
  }
  return (
    <LongList items={entries} itemKey={keyOf} label={t('settings.appViews.decisions')}>
      {(entry) => (
        <ChoiceRow
          name={`app-view/${keyOf(entry)}`}
          label={entry.serverName}
          description={entry.uri}
          stored={entry.decision === 'deny-always' ? 'deny-always' : 'allow-always'}
          save={(decision) => save(entry, decision)}
          options={[
            { value: 'allow-always', label: t('settings.appViews.open') },
            { value: 'deny-always', label: t('settings.appViews.keepClosed') },
            { value: ASK_AGAIN, label: t('settings.appViews.askAgain') },
          ]}
        />
      )}
    </LongList>
  );
}

export default function AppViewSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const asksFirst = settings.mcp?.requireAppLaunchClick === true;
  return (
    <>
      <SwitchRow
        name="ask-before-app-views"
        label={t('settings.appViews.ask')}
        description={t('settings.appViews.askHelp')}
        stored={asksFirst}
        save={(requireAppLaunchClick) => updateSettings({ ...settings, mcp: { ...settings.mcp, requireAppLaunchClick } })}
      />
      {asksFirst && <Decisions />}
    </>
  );
}
