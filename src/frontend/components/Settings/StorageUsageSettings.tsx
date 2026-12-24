"use client";

import React, { useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { StorageKind, StorageUsage, TidyResult } from '@/shared/types/storageUsage';
import { request, useReading } from './api';
import { useSize } from './useSize';

const ADDRESS = '/api/storage-usage';

const NAMES: Readonly<Record<StorageKind, TranslationKey>> = {
  chats: 'settings.storageUsage.chats',
  results: 'settings.storageUsage.results',
  agentMemory: 'settings.storageUsage.agentMemory',
  helpers: 'settings.storageUsage.helpers',
  automations: 'settings.storageUsage.automations',
  statistics: 'settings.storageUsage.statistics',
  versions: 'settings.storageUsage.versions',
  apps: 'settings.storageUsage.apps',
  other: 'settings.storageUsage.other',
};

function Size({ name, bytes, isTotal = false }: { name: string; bytes: number; isTotal?: boolean }) {
  const size = useSize();
  const fontWeight = isTotal ? 650 : undefined;
  return (
    <Box sx={{ display: 'contents' }}>
      <Typography component="dt" sx={{ fontWeight, minWidth: 0, overflowWrap: 'anywhere' }}>{name}</Typography>
      <Typography component="dd" sx={{ m: 0, textAlign: 'right', fontWeight, fontVariantNumeric: 'tabular-nums' }}>{size(bytes)}</Typography>
    </Box>
  );
}

/** What fills the disk, and a button that removes what belongs to no chat any more. Everything else is kept. */
export default function StorageUsageSettings() {
  const { t } = useI18n();
  const size = useSize();
  const { value: usage, failed, readAgain } = useReading<StorageUsage>(ADDRESS);
  const [notice, setNotice] = useState<{ severity: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [isTidying, setIsTidying] = useState(false);

  const tidy = async () => {
    setIsTidying(true);
    try {
      const { removed, freedBytes } = await request<TidyResult>(ADDRESS, 'POST');
      setNotice(removed
        ? { severity: 'success', text: t('settings.storageUsage.freed', { size: size(freedBytes) }) }
        : { severity: 'info', text: t('settings.storageUsage.nothing') });
      await readAgain();
    } catch {
      setNotice({ severity: 'error', text: t('settings.storageUsage.tidyFailed') });
    } finally {
      setIsTidying(false);
    }
  };

  return (
    <>
      {!usage && <Typography role="status" color="textSecondary">{t(failed ? 'settings.storageUsage.failed' : 'settings.storageUsage.counting')}</Typography>}
      {usage && (
        <Box component="dl" sx={{ m: 0, mb: 1.5, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 2, rowGap: 1 }}>
          {usage.kinds.map(({ kind, bytes }) => <Size key={kind} name={t(NAMES[kind])} bytes={bytes} />)}
          <Size name={t('settings.storageUsage.free')} bytes={usage.disk.free} isTotal />
        </Box>
      )}
      {usage?.disk.short && <Alert severity="warning" sx={{ mb: 1 }}>{t('settings.storageUsage.short')}</Alert>}
      <QuietButton onClick={() => void tidy()} disabled={isTidying} sx={{ ml: -1.5 }}>
        {t(isTidying ? 'settings.storageUsage.tidying' : 'settings.storageUsage.tidy')}
      </QuietButton>
      {notice && <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'} sx={{ mt: 1 }}>{notice.text}</Alert>}
    </>
  );
}
