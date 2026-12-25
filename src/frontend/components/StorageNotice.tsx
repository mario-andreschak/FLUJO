'use client';

import { Alert, Box } from '@mui/material';
import { useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { StorageStatus } from '@/shared/types/waitingSave';

async function readStatus(): Promise<StorageStatus | null> {
  try {
    const response = await fetch('/api/storage-status', { cache: 'no-store' });
    return response.ok ? await response.json() as StorageStatus : null;
  } catch {
    return null;
  }
}

/** Says on every page what FLUJO could not save yet, why, and that it keeps trying. Also that new work waits for memory. */
export default function StorageNotice() {
  const { t } = useI18n();
  const [status, setStatus] = useState<StorageStatus | null>(null);
  useUpToDate(['saving'], async () => {
    const next = await readStatus();
    if (!next) return false;
    setStatus(next);
  });
  const waiting = status?.waiting ?? [];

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
      {status?.workWaitsForMemory && <Alert severity="warning" sx={{ borderRadius: 0 }}>{t('storage.workWaitsForMemory')}</Alert>}
      {status?.traceNotWritten && <Alert severity="warning" sx={{ borderRadius: 0 }}>{t('storage.traceNotWritten')}</Alert>}
    </Box>
  );
}
