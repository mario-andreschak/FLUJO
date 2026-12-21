'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FLEET_PROVIDERS, type FleetMachineCreationView, type FleetMachinesInfo, type FleetProblem, type FleetSizePreset } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { FLEET_API, fleetRequest } from './api';
import { pageHidden } from './visibility';

export interface MachinesInfoState {
  info: FleetMachinesInfo | null;
  loading: boolean;
  problem: FleetProblem | null;
  reload: () => void;
}

function readInfo(value: unknown): FleetMachinesInfo {
  const record = value && typeof value === 'object' ? value as Partial<FleetMachinesInfo> : {};
  const sent: Partial<Record<string, FleetSizePreset[]>> = record.sizes && typeof record.sizes === 'object' ? record.sizes : {};
  return {
    creations: Array.isArray(record.creations) ? record.creations.filter((entry): entry is FleetMachineCreationView => Boolean(entry?.creationId)) : [],
    sizes: Object.fromEntries(FLEET_PROVIDERS.map((provider) => [provider, Array.isArray(sent[provider]) ? sent[provider] : []])) as FleetMachinesInfo['sizes'],
  };
}

/** How often to read again: a fixed time, none, or decided from the last answer. */
export type MachinesInfoPoll = number | null | ((info: FleetMachinesInfo | null) => number | null);

/**
 * `GET /api/fleet/machines`: the sizes each provider offers (with the provider's cost hints) and the cloud machines
 * being made. While `pollMs` gives a time it reads again, so a creation's progress shows even when the live stream drops.
 */
export function useMachinesInfo(enabled = true, pollMs: MachinesInfoPoll = null): MachinesInfoState {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [state, setState] = useState<{ info: FleetMachinesInfo | null; loading: boolean; problem: FleetProblem | null }>({ info: null, loading: true, problem: null });
  const [round, setRound] = useState(0);
  const reading = useRef(false);

  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    reading.current = true;
    void fleetRequest<FleetMachinesInfo>(FLEET_API.machines, {}, translate.current).then((result) => {
      if (!current) return;
      setState((previous) => (result.ok
        ? { info: readInfo(result.data), loading: false, problem: null }
        : { info: previous.info, loading: false, problem: result.problem }));
    }).finally(() => {
      if (current) reading.current = false;
    });
    return () => {
      current = false;
      reading.current = false;
    };
  }, [enabled, round, translate]);

  const every = typeof pollMs === 'function' ? pollMs(state.info) : pollMs;
  useInterval(() => {
    if (reading.current || pageHidden()) return;
    setRound((value) => value + 1);
  }, enabled ? every : null);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  return { ...state, reload };
}
