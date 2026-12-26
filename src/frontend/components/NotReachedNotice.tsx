"use client";

import { useSyncExternalStore } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reach } from '@/frontend/services/reach';

/** FLUJO does not answer this window. What stands on the page may be old, and everything goes on by itself. */
export default function NotReachedNotice() {
  const { t } = useI18n();
  const isReached = useSyncExternalStore(reach.watch, reach.is, () => true);
  return !isReached && <Alert severity="warning" role="status" sx={{ borderRadius: 0 }}>{t('reach.lost')}</Alert>;
}
