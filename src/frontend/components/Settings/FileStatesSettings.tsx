"use client";

import React, { useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SnapshotStatus } from '@/shared/types/snapshot';
import { request, useReading } from './api';
import { useSize } from './useSize';

/** The earlier states of files that agents changed. FLUJO clears old ones away by itself. */
export default function FileStatesSettings() {
  const { t, formatNumber } = useI18n();
  const size = useSize();
  const { value: status, readAgain } = useReading<SnapshotStatus>('/api/snapshots');
  const [isAsking, setIsAsking] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [notice, setNotice] = useState<{ severity: 'success' | 'error'; text: string } | null>(null);

  const run = async (work: () => Promise<string>, failed: string) => {
    setIsWorking(true);
    setNotice(null);
    try {
      setNotice({ severity: 'success', text: await work() });
      await readAgain();
    } catch {
      setNotice({ severity: 'error', text: failed });
    } finally {
      setIsWorking(false);
    }
  };
  const deleteAll = () => run(async () => {
    const { reclaimedBytes } = await request<{ reclaimedBytes: number }>(
      '/api/snapshots/cleanup', 'POST', { action: 'delete-all', confirmation: 'DELETE SNAPSHOTS' },
    );
    return t('settings.fileStates.deleted', { size: size(reclaimedBytes) });
  }, t('settings.fileStates.deleteFailed'));
  const openFolder = () => run(async () => {
    await request('/api/snapshots/open-folder', 'POST');
    return t('settings.fileStates.folderOpened');
  }, t('settings.fileStates.folderFailed'));

  const count = status?.usage.repositories.reduce((total, { commitCount }) => total + commitCount, 0) ?? 0;
  return (
    <>
      <Typography role="status">
        {!status ? t('settings.fileStates.counting')
          : count === 0 ? t('settings.fileStates.none')
            : t('settings.fileStates.usage', { count: formatNumber(count), size: size(status.usage.onDiskBytes) })}
      </Typography>
      {status?.overBudget && <Alert severity="warning" sx={{ mt: 1 }}>{t('settings.fileStates.full')}</Alert>}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, ml: -1.5, mt: 0.5 }}>
        {status?.localFolderAccessSupported && (
          <QuietButton disabled={isWorking} onClick={() => void openFolder()}>{t('settings.fileStates.openFolder')}</QuietButton>
        )}
        {count > 0 && (
          <QuietButton disabled={isWorking} onClick={() => setIsAsking(true)}>{t('settings.fileStates.delete')}</QuietButton>
        )}
      </Box>
      {notice && <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'} sx={{ mt: 1 }}>{notice.text}</Alert>}
      <Question
        open={isAsking}
        title={t('settings.fileStates.question')}
        description={t('settings.fileStates.questionHelp')}
        actionLabel={t('settings.fileStates.delete')}
        safeLabel={t('common.cancel')}
        onAction={() => {
          setIsAsking(false);
          void deleteAll();
        }}
        onClose={() => setIsAsking(false)}
      />
    </>
  );
}
