'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { fleetRequest, type FleetRequestInit, type FleetResult } from './api';

export interface FleetActionRunner {
  /** Runs one call; `key` names it so its button can show that it is busy. Never throws. */
  run: <T>(key: string, url: string, init?: FleetRequestInit) => Promise<FleetResult<T>>;
  isPending: (key: string) => boolean;
  anyPending: boolean;
}

/** POST/PATCH/DELETE (and GET) on FLUJO's fleet routes, with the owner-action header and the problem on failure. */
export function useFleetAction(): FleetActionRunner {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  const run = useCallback(async <T,>(key: string, url: string, init: FleetRequestInit = {}): Promise<FleetResult<T>> => {
    setPending((current) => new Set(current).add(key));
    try {
      return await fleetRequest<T>(url, init, translate.current);
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }, [translate]);

  const isPending = useCallback((key: string) => pending.has(key), [pending]);
  return { run, isPending, anyPending: pending.size > 0 };
}
