import { useCallback, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { FactoryObservatorySnapshot } from '@/shared/types/factoryObservatory';
import type { FleetSwarmSummary } from '@/shared/types/fleet';

const REFRESH_MS = 30_000;
/** In the list and in addresses, the team that FACTORY runs by itself is called this. */
export const FACTORY_TREE = 'factory';

export interface FactoryTreeState {
  /** `null` until it was read, and where no FACTORY is set up. */
  snapshot: FactoryObservatorySnapshot | null;
  isStale: boolean;
}

/** The team FACTORY runs by itself, if this computer was started with one. FACTORY tells nobody when it changed. */
export function useFactoryTree(): FactoryTreeState {
  const [state, setState] = useState<FactoryTreeState>({ snapshot: null, isStale: false });
  const load = useCallback(async () => {
    const response = await fetch('/api/factory-observatory', { cache: 'no-store' }).catch(() => null);
    if (response?.ok) {
      setState({ snapshot: await response.json() as FactoryObservatorySnapshot | null, isStale: false });
      return true;
    }
    setState((now) => ({ ...now, isStale: true }));
    return response !== null && response.status < 500;
  }, []);
  useUpToDate(['teams'], load);
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, state.snapshot ? REFRESH_MS : null);
  return state;
}

export function factoryTreeSummary({ mission, factoryId, status, cells, tasks, observedAt }: FactoryObservatorySnapshot, machineId: string): FleetSwarmSummary {
  const done = tasks.filter((task) => /^(done|complete|completed|accepted|closed)$/i.test(task.status)).length;
  return {
    swarmId: FACTORY_TREE,
    kind: 'factory-fleet',
    machineId,
    title: mission || factoryId,
    status: status === 'active' ? 'working' : 'paused',
    members: cells.map(({ id, role }) => ({ name: id, role, state: 'unknown' })),
    tasks: { open: tasks.length - done, working: 0, review: 0, done },
    updatedAt: observedAt,
  };
}
