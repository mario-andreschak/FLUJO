"use client";

import { useEffect } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsReached } from '@/frontend/hooks/useIsReached';
import { reach } from '@/frontend/services/reach';

const isOwnComputer = (host: string) => /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(host);

/** FLUJO does not answer this window. What stands on the page may be old, so no sign turns, and everything goes on by itself. */
export default function NotReachedNotice() {
  const { t } = useI18n();
  const isReached = useIsReached();
  const isClosedHere = !isReached && reach.wasClosed() && !isOwnComputer(window.location.hostname);
  useEffect(() => {
    if (isReached) return undefined;
    const { style } = document.documentElement;
    style.setProperty('--signs-of-work', 'paused');
    return () => { style.removeProperty('--signs-of-work'); };
  }, [isReached]);
  return !isReached && <Alert severity="warning" role="status" sx={{ borderRadius: 0 }}>{t(isClosedHere ? 'reach.closed' : 'reach.lost')}</Alert>;
}
