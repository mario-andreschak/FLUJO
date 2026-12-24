'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { FLEET_PROVIDERS, type FleetMachineCreationView, type FleetMachinesInfo, type FleetProblem, type FleetSizePreset } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { FLEET_API, fleetRequest } from './api';

interface MachinesShown {
  info: FleetMachinesInfo | null;
  loading: boolean;
  problem: FleetProblem | null;
}

export interface MachinesInfoState extends MachinesShown {
  reload: () => void;
}

const NOTHING_READ: MachinesShown = { info: null, loading: true, problem: null };

/** One answer for every part of the page that shows machines, so they never ask separately. */
let shown = NOTHING_READ;
let reading: Promise<boolean> | null = null;
const readers = new Set<() => void>();

function follow(reader: () => void): () => void {
  readers.add(reader);
  return () => {
    readers.delete(reader);
    if (readers.size === 0) shown = NOTHING_READ;
  };
}

function readInfo(value: unknown): FleetMachinesInfo {
  const record = value && typeof value === 'object' ? value as Partial<FleetMachinesInfo> : {};
  const sent: Partial<Record<string, FleetSizePreset[]>> = record.sizes && typeof record.sizes === 'object' ? record.sizes : {};
  return {
    creations: Array.isArray(record.creations) ? record.creations.filter((entry): entry is FleetMachineCreationView => Boolean(entry?.creationId)) : [],
    sizes: Object.fromEntries(FLEET_PROVIDERS.map((provider) => [provider, Array.isArray(sent[provider]) ? sent[provider] : []])) as FleetMachinesInfo['sizes'],
  };
}

function readMachines(t: ReturnType<typeof useI18n>['t']): Promise<boolean> {
  return (reading ??= fleetRequest<FleetMachinesInfo>(FLEET_API.machines, {}, t).then((result) => {
    shown = result.ok
      ? { info: readInfo(result.data), loading: false, problem: null }
      : { info: shown.info, loading: false, problem: result.problem };
    for (const reader of readers) reader();
    return result.ok;
  }).finally(() => { reading = null; }));
}

/**
 * `GET /api/fleet/machines`: the sizes each provider offers (with the provider's cost hints) and the cloud machines
 * being made. It is read again when FLUJO says that something about them changed.
 */
export function useMachinesInfo(enabled = true): MachinesInfoState {
  const { t } = useI18n();
  const state = useSyncExternalStore(follow, () => shown, () => NOTHING_READ);
  const read = useCallback(() => readMachines(t), [t]);
  useUpToDate(['fleet'], read, { enabled, apartMs: 1_000 });
  const reload = useCallback(() => { void read(); }, [read]);
  return { ...state, reload };
}
