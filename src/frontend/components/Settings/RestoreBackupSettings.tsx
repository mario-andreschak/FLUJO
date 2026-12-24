"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { RestoreResponse } from '@/shared/types/backup';
import { createLogger } from '@/utils/logger';
import BackupParts, { RESTORE_PARTS } from './BackupParts';

const log = createLogger('frontend/components/Settings/RestoreBackupSettings');

export default function RestoreBackupSettings({ open }: { open: boolean }) {
  const { t, formatList } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState(() => RESTORE_PARTS.map(({ key }) => key));
  const [isAsking, setIsAsking] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [notice, setNotice] = useState<{ severity: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const isRestoring = useRef(false);

  useEffect(() => { if (notice) noticeRef.current?.focus(); }, [notice]);

  const explain = (result: RestoreResponse) => {
    const failed = RESTORE_PARTS.filter(({ key }) => (result.selectionResults?.[key]?.failed ?? 0) > 0).map(({ label }) => t(label));
    const text = result.code === 'HOST_ACCESS_REQUIRED' ? t('settings.backup.restoreHostAccess')
      : result.status === 'partial' ? t('settings.backup.restorePartial')
        : result.status === 'empty' ? t('settings.backup.restoreEmpty')
          : result.error || t('settings.backup.restoreIncomplete');
    return failed.length ? `${text} ${t('settings.backup.restoreNeedsAttention', { items: formatList(failed) })}` : text;
  };

  const restore = async () => {
    if (!file || isRestoring.current) return;
    isRestoring.current = true;
    setIsAsking(false);
    setIsWorking(true);
    setNotice(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('selections', JSON.stringify(chosen));
      const response = await fetch('/api/restore', { method: 'POST', body: form });
      const result = await response.json() as RestoreResponse;
      if (!response.ok || result.success !== true) {
        setNotice({ severity: result.status === 'partial' ? 'warning' : 'error', text: explain(result) });
        return;
      }
      setNotice({ severity: 'success', text: t('settings.backup.restored') });
      if (fileInput.current) fileInput.current.value = '';
      setFile(null);
    } catch (error) {
      log.error('Error restoring from backup:', error);
      setNotice({ severity: 'error', text: t('settings.backup.restoreIncomplete') });
    } finally {
      isRestoring.current = false;
      setIsWorking(false);
    }
  };

  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <QuietButton disabled={isWorking} onClick={() => fileInput.current?.click()} sx={{ ml: -1.5 }}>
          {t('settings.backup.selectFile')}
        </QuietButton>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".zip"
          aria-label={t('settings.backup.selectFile')}
          onChange={({ target }) => {
            if (!target.files?.length) return;
            setFile(target.files[0]);
            setNotice(null);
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
            disabled={isWorking}
            defaultOpen={open}
          />
          <QuietButton onClick={() => setIsAsking(true)} disabled={isWorking || !file || chosen.length === 0} sx={{ ml: -1.5 }}>
            {t(isWorking ? 'settings.backup.restoring' : 'settings.backup.restore')}
          </QuietButton>
        </>
      )}
      {notice && (
        <Alert ref={noticeRef} tabIndex={-1} severity={notice.severity} role={notice.severity === 'success' ? 'status' : 'alert'} sx={{ mt: 1 }}>
          {notice.text}
        </Alert>
      )}
      <Question
        open={isAsking}
        title={t('settings.backup.confirmTitle')}
        description={t('settings.backup.confirmBody')}
        actionLabel={t('settings.backup.restoreAction')}
        safeLabel={t('common.cancel')}
        onAction={() => void restore()}
        onClose={() => setIsAsking(false)}
      />
    </>
  );
}
