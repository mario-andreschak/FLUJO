"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import type { Settings } from '@/shared/types/storage';
import { SwitchRow } from './SavedRow';

/** Whether an AI answers without an agent: for outside programs, and in chats. */
export default function ModelAccessSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const access = settings.modelAccess;
  const save = (change: Settings['modelAccess']) => (
    updateSettings((now) => ({ ...now, modelAccess: { ...now.modelAccess, ...change } }))
  );
  return (
    <>
      <SwitchRow
        name="chat-without-agent"
        label={t('settings.modelAccess.quickLabel')}
        description={t('settings.modelAccess.quickDescription')}
        stored={access?.quickChat !== false}
        save={(quickChat) => save({ quickChat })}
      />
      <SwitchRow
        name="programs-without-agent"
        label={t('settings.modelAccess.directLabel')}
        description={t('settings.modelAccess.directDescription')}
        stored={access?.directModelCalls !== false}
        save={(directModelCalls) => save({ directModelCalls })}
      />
    </>
  );
}
