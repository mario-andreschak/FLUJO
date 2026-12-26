"use client";

import React, { useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import BackupJobs from './BackupJobs';
import BackupParts, { RESTORE_PARTS } from './BackupParts';
import RestoreQuestion from './RestoreQuestion';
import { restoreFile, useBackups } from './useBackups';

export default function RestoreBackupSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const { backups, file: sending, isSending, ask } = useBackups('restore');
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState(() => RESTORE_PARTS.map(({ key }) => key));
  const [asked, setAsked] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);

  const bringBack = async (chosenFile: File, selections: string[]) => {
    const id = await restoreFile(chosenFile, selections);
    if (id) setAsked(id);
  };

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
          <MainButton onClick={() => { if (file) void bringBack(file, chosen); setFile(null); }} disabled={!file || chosen.length === 0} loading={isSending} sx={{ my: 1 }}>
            {t('settings.backup.restore')}
          </MainButton>
        </>
      )}
      <BackupJobs
        list={{ title: t('settings.backup.restores') }}
        backups={backups}
        file={sending}
        onReview={({ id }) => setAsked(id)}
        onSendAgain={() => { if (sending) void bringBack(sending.file, sending.selections); }}
        onAsk={(method, backup, body) => void ask(method, backup, body)}
      />
      <RestoreQuestion id={asked} onClose={() => setAsked(undefined)} />
    </>
  );
}
