"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { SwitchRow } from './SavedRow';

export default function AfterRestartSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  return (
    <SwitchRow
      name="go-on-after-restart"
      label={t('settings.afterRestart.goOn')}
      description={t('settings.afterRestart.goOnHelp')}
      stored={settings.goOnAfterRestart !== false}
      save={(goOnAfterRestart) => updateSettings((now) => ({ ...now, goOnAfterRestart }))}
    />
  );
}
