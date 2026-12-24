'use client';

import { Alert, Box } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { StorageStatus } from '@/shared/types/waitingSave';

const LOOK_MS = 30_000;
const LOOK_WHILE_WAITING_MS = 5_000;

async function readStatus(): Promise<StorageStatus | null> {
  try {
    const response = await fetch('/api/storage-status', { cache: 'no-store' });
    return response.ok ? await response.json() as StorageStatus : null;
  } catch {
    return null;
  }
}

/** Says on every page what FLUJO could not save yet, why, and that it keeps trying. */
export default function StorageNotice() {
  const { t } = useI18n();
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const look = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    void readStatus().then(next => { if (next) setStatus(next); });
  }, []);

  useEffect(() => {
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [look]);
  const waiting = status?.waiting ?? [];
  useInterval(look, waiting.length || status?.traceNotWritten ? LOOK_WHILE_WAITING_MS : LOOK_MS);

  const problems = [...new Set(waiting.map(save => save.problem))];
  return (
    <Box role="status" sx={{ position: 'relative', zIndex: 1, bgcolor: 'background.paper' }}>
      {problems.map(problem => (
        <Alert key={problem} severity="warning" sx={{ borderRadius: 0 }}>
          {t(`storage.notSaved.${problem}`)}{' '}
          {t('storage.waiting', {
            things: [...new Set(waiting.filter(save => save.problem === problem).map(save => t(`storage.kind.${save.kind}`)))].join(', '),
          })}
        </Alert>
      ))}
      {status?.traceNotWritten && <Alert severity="warning" sx={{ borderRadius: 0 }}>{t('storage.traceNotWritten')}</Alert>}
    </Box>
  );
}
