"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { mcpFolderAccessOf, type McpFolderAccess } from '@/shared/config/mcpFolderAccess';
import { ChoiceRow } from './SavedRow';

const EXPLANATIONS = {
  off: 'settings.folderAccess.offDescription',
  auto: 'settings.folderAccess.autoDescription',
  always: 'settings.folderAccess.alwaysDescription',
} as const;

/** Which folders apps may use (#1492). */
export default function FolderAccessSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const access = mcpFolderAccessOf(settings);
  return (
    <ChoiceRow<McpFolderAccess>
      name="folder-access"
      label={t('settings.folderAccess.label')}
      description={t(EXPLANATIONS[access])}
      stored={access}
      save={(folderAccess) => updateSettings((now) => ({ ...now, mcp: { ...now.mcp, folderAccess } }))}
      options={[
        { value: 'off', label: t('settings.folderAccess.off') },
        { value: 'auto', label: t('settings.folderAccess.auto') },
        { value: 'always', label: t('settings.folderAccess.always') },
      ]}
    />
  );
}
