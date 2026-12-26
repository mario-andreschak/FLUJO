"use client";

import React from 'react';
import { Checkbox, FormControlLabel, FormGroup, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';

interface BackupPart {
  key: string;
  label: TranslationKey;
  description: TranslationKey;
}

export const RESTORE_PARTS: readonly BackupPart[] = [
  { key: 'models', label: 'settings.backup.option.models', description: 'settings.backup.option.modelsDescription' },
  { key: 'mcpServers', label: 'settings.backup.option.servers', description: 'settings.backup.option.serversDescription' },
  { key: 'mcpServersFolder', label: 'settings.backup.option.serverFiles', description: 'settings.backup.option.serverFilesDescription' },
  { key: 'flows', label: 'settings.backup.option.flows', description: 'settings.backup.option.flowsDescription' },
  { key: 'automations', label: 'settings.backup.option.automations', description: 'settings.backup.option.automationsDescription' },
  { key: 'chatHistory', label: 'settings.backup.option.history', description: 'settings.backup.option.historyDescription' },
  { key: 'settings', label: 'settings.backup.option.settings', description: 'settings.backup.option.settingsDescription' },
  { key: 'globalEnvVars', label: 'settings.backup.option.globals', description: 'settings.backup.option.globalsDescription' },
  { key: 'encryptionKey', label: 'settings.backup.option.encryption', description: 'settings.backup.option.encryptionDescription' },
];

/** Keys and the files of apps never leave this computer in an ordinary backup. */
export const BACKUP_PARTS = RESTORE_PARTS.filter(({ key }) => key !== 'encryptionKey' && key !== 'mcpServersFolder');

interface BackupPartsProps {
  title: string;
  parts: readonly BackupPart[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
  disabled: boolean;
  defaultOpen: boolean;
}

/** What goes into a backup or comes out of one. */
export default function BackupParts({ title, parts, chosen, onChange, disabled, defaultOpen }: BackupPartsProps) {
  const { t } = useI18n();
  const choose = (keys: ReadonlySet<string>) => onChange(parts.map(({ key }) => key).filter((key) => keys.has(key)));
  return (
    <Fold title={title} defaultOpen={defaultOpen}>
      <QuietButton disabled={disabled} onClick={() => choose(new Set(parts.map(({ key }) => key)))}>{t('settings.backup.selectAll')}</QuietButton>
      <QuietButton disabled={disabled} onClick={() => choose(new Set())}>{t('settings.backup.deselectAll')}</QuietButton>
      <FormGroup sx={{ gap: 1, my: 1 }}>
        {parts.map(({ key, label, description }) => (
          <FormControlLabel
            key={key}
            sx={{ alignItems: 'flex-start', mr: 0 }}
            control={(
              <Checkbox
                name={key}
                checked={chosen.includes(key)}
                disabled={disabled}
                onChange={(_event, checked) => choose(new Set(checked ? [...chosen, key] : chosen.filter((other) => other !== key)))}
              />
            )}
            label={(
              <>
                <Typography component="span" sx={{ display: 'block', pt: 1 }}>{t(label)}</Typography>
                <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{t(description)}</Typography>
              </>
            )}
          />
        ))}
      </FormGroup>
    </Fold>
  );
}
