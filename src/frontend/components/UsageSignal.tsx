"use client";

import { useEffect } from 'react';
import { useMay } from '@/frontend/access/rights';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/UsageSignal');

/** Lets the server send the anonymous signal of the day. It decides whether there is one to send. */
export default function UsageSignal() {
  const { settingsHydrated } = useStorage();
  const maySend = useMay('installation');
  useEffect(() => {
    if (!settingsHydrated || !maySend) return;
    fetch('/api/telemetry/daily-active', { method: 'POST' })
      .catch((error) => log.debug('The daily signal has to wait for the next visit', error));
  }, [settingsHydrated, maySend]);
  return null;
}
