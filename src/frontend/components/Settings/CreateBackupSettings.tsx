"use client";

import React, { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { createLogger } from '@/utils/logger';
import BackupParts, { BACKUP_PARTS } from './BackupParts';
import { saveAsFile } from '@/frontend/utils/saveAsFile';

const log = createLogger('frontend/components/Settings/CreateBackupSettings');

const OUTCOMES = {
  complete: { severity: 'success', text: 'settings.backup.created' },
  partial: { severity: 'warning', text: 'settings.backup.partial' },
  failed: { severity: 'error', text: 'settings.backup.createFailed' },
} as const satisfies Record<string, { severity: 'success' | 'warning' | 'error'; text: TranslationKey }>;

export default function CreateBackupSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState(() => BACKUP_PARTS.map(({ key }) => key));
  const [isWorking, setIsWorking] = useState(false);
  const [outcome, setOutcome] = useState<keyof typeof OUTCOMES | null>(null);

  const create = async () => {
    setIsWorking(true);
    setOutcome(null);
    try {
      const response = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selections: chosen }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const date = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
      saveAsFile(await response.blob(), `flujo-backup-${date}.zip`);
      setOutcome(response.headers.get('X-Flujo-Backup-Status') === 'partial' ? 'partial' : 'complete');
    } catch (error) {
      log.error('Error creating backup:', error);
      setOutcome('failed');
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <>
      <Typography color="textSecondary" sx={{ mb: 1 }}>{t('settings.backup.credentialOmission')}</Typography>
      <BackupParts
        title={t('settings.backup.createHelp')}
        parts={BACKUP_PARTS}
        chosen={chosen}
        onChange={setChosen}
        disabled={isWorking}
        defaultOpen={open}
      />
      <QuietButton onClick={() => void create()} disabled={isWorking || chosen.length === 0} sx={{ ml: -1.5 }}>
        {t(isWorking ? 'settings.backup.creating' : 'settings.backup.create')}
      </QuietButton>
      {outcome && (
        <Alert severity={OUTCOMES[outcome].severity} role={outcome === 'failed' ? 'alert' : 'status'} sx={{ mt: 1 }}>
          {t(OUTCOMES[outcome].text)}
        </Alert>
      )}
    </>
  );
}
