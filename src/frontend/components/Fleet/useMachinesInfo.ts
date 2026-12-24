'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { FLEET_PROVIDERS, type FleetMachineCreationView, type FleetMachinesInfo, type FleetProblem, type FleetSizePreset } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { keepUpToDate } from '@/frontend/services/changes';
import { FLEET_API, fleetRequest } from './api';

interface MachinesShown {
  info: FleetMachinesInfo | null;
  loading: boolean;
  problem: FleetProblem | null;
}

export interface MachinesInfoState extends MachinesShown {
  reload: () => void;
}

type Translate = ReturnType<typeof useI18n>['t'];

const READS_APART_MS = 1_000;
const NOTHING_READ: MachinesShown = { info: null, loading: true, problem: null };

/** One answer for every part of the page that shows machines, so they never ask separately. */
let shown = NOTHING_READ;
let reading: Promise<boolean> | null = null;
const readers = new Set<() => void>();
let wantedBy = 0;
let stopReading: (() => void) | undefined;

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

function readMachines(t: Translate): Promise<boolean> {
  return (reading ??= fleetRequest<FleetMachinesInfo>(FLEET_API.machines, {}, t).then((result) => {
    shown = result.ok
      ? { info: readInfo(result.data), loading: false, problem: null }
      : { info: shown.info, loading: false, problem: result.problem };
    for (const reader of readers) reader();
    return result.ok;
  }).finally(() => { reading = null; }));
}

/** A read that is on its way may miss what was just saved, so this one begins after it. */
async function readMachinesAgain(t: Translate): Promise<boolean> {
  await reading;
  return readMachines(t);
}

function keepReading(t: Translate): () => void {
  wantedBy += 1;
  if (wantedBy === 1) stopReading = keepUpToDate(() => ['fleet'], () => readMachinesAgain(t), READS_APART_MS);
  return () => {
    wantedBy -= 1;
    if (wantedBy === 0) stopReading?.();
  };
}

/**
 * `GET /api/fleet/machines`: the sizes each provider offers (with the provider's cost hints) and the cloud machines
 * being made. It is read again when FLUJO says that something about them changed.
 */
export function useMachinesInfo(enabled = true): MachinesInfoState {
  const { t } = useI18n();
  const state = useSyncExternalStore(follow, () => shown, () => NOTHING_READ);
  useEffect(() => (enabled ? keepReading(t) : undefined), [enabled, t]);
  const reload = useCallback(() => { void readMachinesAgain(t); }, [t]);
  return { ...state, reload };
}
