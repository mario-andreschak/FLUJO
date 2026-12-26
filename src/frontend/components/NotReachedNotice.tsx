"use client";

import { useEffect } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsReached } from '@/frontend/hooks/useIsReached';

/** FLUJO does not answer this window. What stands on the page may be old, so no sign turns, and everything goes on by itself. */
export default function NotReachedNotice() {
  const { t } = useI18n();
  const isReached = useIsReached();
  useEffect(() => {
    if (isReached) return undefined;
    const { style } = document.documentElement;
    style.setProperty('--signs-of-work', 'paused');
    return () => { style.removeProperty('--signs-of-work'); };
  }, [isReached]);
  return !isReached && <Alert severity="warning" role="status" sx={{ borderRadius: 0 }}>{t('reach.lost')}</Alert>;
}
