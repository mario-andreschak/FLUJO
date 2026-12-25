'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { fleetRequest, type FleetRequestInit, type FleetResult } from './api';

export interface FleetActionRunner {
  /** Runs one call; `key` names it so its button can show that it is busy. Never throws. */
  run: <T>(key: string, url: string, init?: FleetRequestInit) => Promise<FleetResult<T>>;
  /** The same for work of several steps: all its keys are busy until it is over. */
  during: <T>(keys: readonly string[], work: () => Promise<T>) => Promise<T>;
  isPending: (key: string) => boolean;
  anyPending: boolean;
}

/** POST/PATCH/DELETE (and GET) on FLUJO's fleet routes, with the owner-action header and the problem on failure. */
export function useFleetAction(): FleetActionRunner {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  const during = useCallback(async <T,>(keys: readonly string[], work: () => Promise<T>): Promise<T> => {
    setPending((current) => new Set([...current, ...keys]));
    try {
      return await work();
    } finally {
      const over = new Set(keys);
      setPending((current) => new Set([...current].filter((key) => !over.has(key))));
    }
  }, []);
  const run = useCallback(
    <T,>(key: string, url: string, init: FleetRequestInit = {}) => during([key], () => fleetRequest<T>(url, init, translate.current)),
    [during, translate],
  );

  const isPending = useCallback((key: string) => pending.has(key), [pending]);
  return { run, during, isPending, anyPending: pending.size > 0 };
}
