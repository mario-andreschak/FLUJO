import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { onReturn } from '@/frontend/hooks/useOnReturn';
import { keepUpToDate } from '@/frontend/services/changes';
import type { FleetMachineView, FleetProblem, FleetRemoteResources } from '@/shared/types/fleet';
import { FLEET_API, fleetRequest } from '../api';

const READ_TIMEOUT_MS = 60_000;

const listOf = <Item,>(value: Item[] | undefined): Item[] => (Array.isArray(value) ? value : []);

function complete(value: Partial<FleetRemoteResources> | null): FleetRemoteResources {
  return {
    ...value,
    models: listOf(value?.models),
    agents: listOf(value?.agents),
    tools: listOf(value?.tools),
    chats: listOf(value?.chats),
    personas: listOf(value?.personas),
    meetings: Array.isArray(value?.meetings) ? value.meetings : undefined,
  };
}

/**
 * What a machine has and is working on, read again when its numbers change and when the person comes back to this
 * window. A machine that sleeps is only asked by `wake`.
 */
export function useMachineResources({ machineId, state, resources: counts }: FleetMachineView) {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [resources, setResources] = useState<FleetRemoteResources | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [isWaking, setIsWaking] = useState(false);
  const newest = useRef(0);
  const numbers = JSON.stringify(counts);
  const isAwake = state === 'online';

  const read = useCallback(async (wake: boolean) => {
    const round = ++newest.current;
    const result = await fleetRequest<FleetRemoteResources>(FLEET_API.machineResources(machineId, { wake }), { timeoutMs: READ_TIMEOUT_MS }, translate.current);
    if (round !== newest.current) return true;
    if (result.ok) {
      setResources(complete(result.data));
      setCheckedAt(Date.now());
    }
    setProblem(result.ok ? null : result.problem);
    return result.ok;
  }, [machineId, translate]);

  useEffect(() => {
    if (!isAwake) return undefined;
    const lookAgain = () => { void read(false); };
    const stopCurrent = keepUpToDate(() => ['fleet'], () => read(false), 500);
    const stopReturns = onReturn(lookAgain);
    return () => {
      stopCurrent();
      stopReturns();
    };
  }, [isAwake, numbers, read]);
  useEffect(() => () => { newest.current += 1; }, []);

  return {
    resources,
    problem,
    checkedAt,
    isWaking,
    wake: async () => {
      setIsWaking(true);
      await read(true);
      setIsWaking(false);
    },
  };
}

export type MachineResources = ReturnType<typeof useMachineResources>;
