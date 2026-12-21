'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { FLEET_API, fleetRequest } from './api';
import type { CreationView, MachinesInfo } from './routeShapes';

export interface MachinesInfoState {
  info: MachinesInfo | null;
  loading: boolean;
  problem: FleetProblem | null;
  reload: () => void;
}

function readInfo(value: unknown): MachinesInfo {
  const record = value && typeof value === 'object' ? value as Partial<MachinesInfo> : {};
  return {
    creations: Array.isArray(record.creations) ? record.creations.filter((entry): entry is CreationView => Boolean(entry?.creationId)) : [],
    sizes: record.sizes && typeof record.sizes === 'object' ? record.sizes : {},
  };
}

/**
 * `GET /api/fleet/machines`: the sizes each provider offers (with the provider's cost hints) and the cloud machines
 * being made. While `pollMs` is set it reads again, so a creation's progress shows even when the live stream drops.
 */
export function useMachinesInfo(enabled = true, pollMs: number | null = null): MachinesInfoState {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [state, setState] = useState<{ info: MachinesInfo | null; loading: boolean; problem: FleetProblem | null }>({ info: null, loading: true, problem: null });
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    void fleetRequest<MachinesInfo>(FLEET_API.machines, {}, translate.current).then((result) => {
      if (!current) return;
      setState((previous) => (result.ok
        ? { info: readInfo(result.data), loading: false, problem: null }
        : { info: previous.info, loading: false, problem: result.problem }));
    });
    return () => { current = false; };
  }, [enabled, round, translate]);

  useInterval(() => setRound((value) => value + 1), enabled ? pollMs : null);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  return { ...state, reload };
}
