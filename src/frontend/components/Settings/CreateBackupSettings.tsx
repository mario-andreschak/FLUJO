"use client";

import React, { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { MainButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf } from '@/frontend/utils/request';
import type { TranslationKey } from '@/frontend/i18n';
import { UploadDiskFullError } from '@/frontend/utils/uploadInParts';
import { createLogger } from '@/utils/logger';
import BackupJobs from './BackupJobs';
import BackupParts, { BACKUP_PARTS } from './BackupParts';
import RestoreQuestion from './RestoreQuestion';
import { useBackups } from './useBackups';

const log = createLogger('frontend/components/Settings/CreateBackupSettings');

export default function CreateBackupSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const { backups, create, restoreKept, ask } = useBackups('backup');
  const [chosen, setChosen] = useState(() => BACKUP_PARTS.map(({ key }) => key));
  const [asked, setAsked] = useState<string>();
  const [isWorking, setIsWorking] = useState(false);
  const [problem, setProblem] = useState<{ says: TranslationKey; reason?: string } | null>(null);

  const attempt = async (task: () => Promise<unknown>, failed: TranslationKey) => {
    setIsWorking(true);
    setProblem(null);
    try {
      await task();
    } catch (error) {
      log.error('A backup did not start:', error);
      setProblem(error instanceof UploadDiskFullError ? { says: 'settings.backup.sendingDiskFull' } : { says: failed, reason: reasonOf(error) });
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
      <MainButton
        onClick={() => void attempt(() => create(chosen), 'settings.backup.createFailed')}
        disabled={chosen.length === 0}
        loading={isWorking}
        sx={{ my: 1 }}
      >
        {t('settings.backup.create')}
      </MainButton>
      {problem && <Alert severity="error" sx={{ mt: 1 }}><Reason says={t(problem.says)}>{problem.reason ?? ''}</Reason></Alert>}
      <BackupJobs
        list={{ title: t('settings.backup.list'), help: t('settings.backup.listHelp') }}
        backups={backups}
        onRestore={(backup) => void attempt(async () => setAsked(await restoreKept(backup, backup.selections)), 'settings.backup.restoreIncomplete')}
        onAsk={(method, backup, body) => void ask(method, backup, body)}
      />
      <RestoreQuestion id={asked} onClose={() => setAsked(undefined)} />
    </>
  );
}
