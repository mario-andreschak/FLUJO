'use client';

import { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Paper, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { StorageKind, StorageUsage, TidyResult } from '@/shared/types/storageUsage';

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

const UNITS = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'];

async function ask<T>(method: 'GET' | 'POST'): Promise<T | null> {
  try {
    const response = await fetch('/api/storage-usage', { method });
    return response.ok ? await response.json() as T : null;
  } catch {
    return null;
  }
}

/** What fills the disk, and a button that removes what belongs to no chat any more. Everything else is kept. */
export default function StorageUsageSettings() {
  const { t, formatNumber } = useI18n();
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [notice, setNotice] = useState<{ severity: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [tidying, setTidying] = useState(false);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void ask<StorageUsage>('GET').then((answer) => {
      if (cancelled) return;
      if (answer) setUsage(answer);
      else setNotice({ severity: 'error', text: t('settings.storageUsage.failed') });
    });
    return () => { cancelled = true; };
  }, [asked, t]);

  const size = (bytes: number) => {
    const kilobytes = Math.ceil(bytes / 1000);
    const power = kilobytes < 1000 ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log10(kilobytes) / 3));
    return formatNumber(kilobytes / 1000 ** power, { style: 'unit', unit: UNITS[power], maximumFractionDigits: power > 1 ? 1 : 0 });
  };

  const tidy = async () => {
    setTidying(true);
    const result = await ask<TidyResult>('POST');
    setTidying(false);
    if (!result) {
      setNotice({ severity: 'error', text: t('settings.storageUsage.tidyFailed') });
      return;
    }
    setNotice(result.removed
      ? { severity: 'success', text: t('settings.storageUsage.freed', { size: size(result.freedBytes) }) }
      : { severity: 'info', text: t('settings.storageUsage.nothing') });
    setAsked((count) => count + 1);
  };

  return (
    <Paper sx={{ p: { xs: 2, sm: 3 }, mb: 3 }}>
      <Typography variant="subtitle1" component="h3" gutterBottom sx={{ fontWeight: 'bold' }}>
        {t('settings.storageUsage.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{t('settings.storageUsage.help')}</Typography>
      {!usage && !notice && (
        <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
          <CircularProgress size={20} aria-hidden />
          <Typography variant="body2">{t('settings.storageUsage.counting')}</Typography>
        </Box>
      )}
      {usage && (
        <Box component="dl" sx={{ m: 0, mb: 2, maxWidth: 480, display: 'grid', gridTemplateColumns: '1fr auto', columnGap: 2, rowGap: 0.75 }}>
          {usage.kinds.map(({ kind, bytes }) => (
            <Box key={kind} sx={{ display: 'contents' }}>
              <Typography component="dt" variant="body2">{t(NAMES[kind])}</Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{size(bytes)}</Typography>
            </Box>
          ))}
          <Typography component="dt" variant="body2" sx={{ fontWeight: 'bold' }}>{t('settings.storageUsage.free')}</Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontWeight: 'bold', fontVariantNumeric: 'tabular-nums' }}>
            {size(usage.disk.free)}
          </Typography>
        </Box>
      )}
      {usage?.disk.short && <Alert severity="warning" sx={{ mb: 2 }}>{t('settings.storageUsage.short')}</Alert>}
      {notice && <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'} sx={{ mb: 2 }}>{notice.text}</Alert>}
      <Button variant="outlined" onClick={() => void tidy()} disabled={tidying} startIcon={tidying ? <CircularProgress size={20} /> : null} sx={{ minHeight: 44 }}>
        {t(tidying ? 'settings.storageUsage.tidying' : 'settings.storageUsage.tidy')}
      </Button>
    </Paper>
  );
}
