"use client";

import React, { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import type { TranslationKey } from '@/frontend/i18n';
import { UploadDiskFullError } from '@/frontend/utils/uploadInParts';
import type { BackupJob } from '@/shared/types/backup';
import { createLogger } from '@/utils/logger';
import BackupJobs from './BackupJobs';
import BackupParts, { BACKUP_PARTS } from './BackupParts';
import { useBackups } from './useBackups';

const log = createLogger('frontend/components/Settings/CreateBackupSettings');

export default function CreateBackupSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const { backups, create, restoreKept, ask } = useBackups('backup');
  const [chosen, setChosen] = useState(() => BACKUP_PARTS.map(({ key }) => key));
  const [toRestore, setToRestore] = useState<BackupJob | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const wordsOf = useRefusalWords();

  const attempt = async (task: () => Promise<void>, failed: TranslationKey) => {
    setIsWorking(true);
    setProblem(null);
    try {
      await task();
    } catch (error) {
      log.error('A backup did not start:', error);
      setProblem(wordsOf(error, t(error instanceof UploadDiskFullError ? 'settings.backup.sendingDiskFull' : failed)));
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
      <QuietButton
        onClick={() => void attempt(() => create(chosen), 'settings.backup.createFailed')}
        disabled={isWorking || chosen.length === 0}
        sx={{ ml: -1.5 }}
      >
        {t('settings.backup.create')}
      </QuietButton>
      {problem && <Alert severity="error" sx={{ mt: 1 }}>{problem}</Alert>}
      {backups.length > 0 && (
        <>
          <Typography component="h3" variant="subtitle1" sx={{ mt: 2 }}>{t('settings.backup.list')}</Typography>
          <Typography variant="body2" color="textSecondary">{t('settings.backup.listHelp')}</Typography>
          <BackupJobs backups={backups} onRestore={setToRestore} onAsk={(method, backup) => void ask(method, backup)} />
        </>
      )}
      <Question
        open={toRestore !== null}
        title={t('settings.backup.confirmTitle')}
        description={t('settings.backup.confirmBody')}
        actionLabel={t('settings.backup.restoreAction')}
        safeLabel={t('common.cancel')}
        onAction={() => {
          setToRestore(null);
          if (toRestore) void attempt(() => restoreKept(toRestore, toRestore.selections), 'settings.backup.restoreIncomplete');
        }}
        onClose={() => setToRestore(null)}
      />
    </>
  );
}
