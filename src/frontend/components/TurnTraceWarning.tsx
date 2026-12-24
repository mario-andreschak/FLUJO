'use client';

import { Alert } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';

interface TurnTraceStatus {
  enabled: boolean;
  warning?: 'write';
}

export default function TurnTraceWarning() {
  const { t } = useI18n();
  const [status, setStatus] = useState<TurnTraceStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/turn-trace-status', { cache: 'no-store' });
      if (response.ok) setStatus(await response.json() as TurnTraceStatus);
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void fetch('/api/turn-trace-status', { cache: 'no-store' })
      .then(async response => {
        if (response.ok && mounted) setStatus(await response.json() as TurnTraceStatus);
      })
      .catch(() => undefined);
    return () => { mounted = false; };
  }, []);
  useInterval(() => { void refresh(); }, status?.enabled ? 5_000 : null);

  if (status?.warning !== 'write') return null;
  return <Alert severity="warning" sx={{ borderRadius: 0 }}>{t('turnTrace.writeWarning')}</Alert>;
}
