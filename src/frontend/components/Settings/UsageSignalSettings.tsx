"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useReading } from '@/frontend/hooks/useReading';
import { SwitchRow } from './SavedRow';

/** The anonymous signal that counts how many FLUJOs are in use. */
export default function UsageSignalSettings() {
  const { settings, updateSettings } = useStorage();
  const { t, tp } = useI18n();
  const { value: today } = useReading<{ count: number }>('/api/telemetry/daily-active');
  return (
    <SwitchRow
      name="usage-signal"
      label={t('settings.privacy.shareLabel')}
      description={(
        <>
          {t('settings.privacy.shareDescription')}
          {today && today.count > 0 ? ` ${tp('settings.privacy.count', today.count)}` : null}
        </>
      )}
      stored={settings.telemetry?.enabled !== false}
      save={(enabled) => updateSettings((now) => ({ ...now, telemetry: { ...now.telemetry, enabled } }))}
    />
  );
}
