"use client";

import React, { useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import BackupJobs from './BackupJobs';
import BackupParts, { RESTORE_PARTS } from './BackupParts';
import { restoreFile, useBackups } from './useBackups';

export default function RestoreBackupSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const { backups, file: sending, isSending, ask } = useBackups('restore');
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState(() => RESTORE_PARTS.map(({ key }) => key));
  const [isAsking, setIsAsking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <QuietButton onClick={() => fileInput.current?.click()} sx={{ ml: -1.5 }}>{t('settings.backup.selectFile')}</QuietButton>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".zip"
          aria-label={t('settings.backup.selectFile')}
          onChange={({ target }) => {
            if (target.files?.length) setFile(target.files[0]);
            target.value = '';
          }}
        />
        {file && <Typography sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{t('settings.backup.selectedFile', { name: file.name })}</Typography>}
      </Box>
      {(file || open) && (
        <>
          <BackupParts
            title={t('settings.backup.restoreHelp')}
            parts={RESTORE_PARTS}
            chosen={chosen}
            onChange={setChosen}
            disabled={false}
            defaultOpen={open}
          />
          <QuietButton onClick={() => setIsAsking(true)} disabled={isSending || !file || chosen.length === 0} sx={{ ml: -1.5 }}>
            {t('settings.backup.restore')}
          </QuietButton>
        </>
      )}
      <BackupJobs
        backups={backups}
        file={sending}
        onSendAgain={() => { if (sending) void restoreFile(sending.file, sending.selections); }}
        onAsk={(method, backup) => void ask(method, backup)}
      />
      <Question
        open={isAsking}
        title={t('settings.backup.confirmTitle')}
        description={t('settings.backup.confirmBody')}
        actionLabel={t('settings.backup.restoreAction')}
        safeLabel={t('common.cancel')}
        onAction={() => {
          setIsAsking(false);
          if (!file) return;
          void restoreFile(file, chosen);
          setFile(null);
        }}
        onClose={() => setIsAsking(false)}
      />
    </>
  );
}
