"use client";

import React, { useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { STORAGE_KINDS, type StorageKind, type StorageUsage, type TidyResult } from '@/shared/types/storageUsage';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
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

const USUALLY: StorageUsage = { kinds: [], disk: { free: 0, total: 0, short: false } };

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
  const reading = useReading<StorageUsage>(ADDRESS);
  const [notice, setNotice] = useState<{ severity: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [isTidying, setIsTidying] = useState(false);

  const tidy = async () => {
    setIsTidying(true);
    try {
      const { removed, freedBytes } = await request<TidyResult>(ADDRESS, 'POST');
      setNotice(removed
        ? { severity: 'success', text: t('settings.storageUsage.freed', { size: size(freedBytes) }) }
        : { severity: 'info', text: t('settings.storageUsage.nothing') });
      await reading.readAgain();
    } catch {
      setNotice({ severity: 'error', text: t('settings.storageUsage.tidyFailed') });
    } finally {
      setIsTidying(false);
    }
  };

  return (
    <>
      <WhenRead from={reading} waiting={t('settings.storageUsage.counting')} usually={USUALLY}>
        {({ kinds, disk }) => (
          <>
            <Box component="dl" sx={{ m: 0, mb: 1.5, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 2, rowGap: 1 }}>
              {STORAGE_KINDS.map((kind) => <Size key={kind} name={t(NAMES[kind])} bytes={kinds.find((one) => one.kind === kind)?.bytes ?? 0} />)}
              <Size name={t('settings.storageUsage.free')} bytes={disk.free} isTotal />
            </Box>
            {disk.short && <Alert severity="warning" sx={{ mb: 1 }}>{t('settings.storageUsage.short')}</Alert>}
          </>
        )}
      </WhenRead>
      <QuietButton onClick={() => void tidy()} disabled={isTidying} sx={{ ml: -1.5 }}>
        {t(isTidying ? 'settings.storageUsage.tidying' : 'settings.storageUsage.tidy')}
      </QuietButton>
      {notice && <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'} sx={{ mt: 1 }}>{notice.text}</Alert>}
    </>
  );
}
