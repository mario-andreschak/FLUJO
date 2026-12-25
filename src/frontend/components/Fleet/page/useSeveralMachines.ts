import { useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetMachineView, FleetMachinesAction, FleetMachinesActionResult, FleetProblem } from '@/shared/types/fleet';
import { FLEET_API, fleetRequest } from '../api';
import { CONTROL_KEYS } from '../fleetText';
import type { PageParts } from './pageParts';
import { actionKey } from './useMachineActions';

export const SEVERAL_LABELS: Record<FleetMachinesAction, TranslationKey> = {
  update: CONTROL_KEYS.update,
  wake: CONTROL_KEYS.wake,
  sleep: CONTROL_KEYS.sleep,
  disconnect: CONTROL_KEYS.unlink,
};

export interface FailedOnSome {
  action: FleetMachinesAction;
  machines: { name: string; problem: FleetProblem }[];
}

/** The machines a person chose in the list, and one thing done with all of them. */
export function useSeveralMachines({ actions, refresh, unlessUndone, leave }: Pick<PageParts, 'actions' | 'refresh' | 'unlessUndone' | 'leave'>) {
  const { t, tp } = useI18n();
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [failed, setFailed] = useState<FailedOnSome | null>(null);

  const tell = async (action: FleetMachinesAction, machines: readonly FleetMachineView[]): Promise<void> => {
    setFailed(null);
    const result = await fleetRequest<FleetMachinesActionResult>(FLEET_API.machinesAction, {
      method: 'POST',
      body: { action, machineIds: machines.map(({ machineId }) => machineId) },
      keepalive: action === 'disconnect',
    }, t);
    const problems = new Map(result.ok ? result.data.results.map(({ machineId, problem }) => [machineId, problem]) : machines.map(({ machineId }) => [machineId, result.problem]));
    const without = machines.flatMap(({ machineId, name }) => {
      const problem = problems.get(machineId);
      return problem ? [{ name, problem }] : [];
    });
    if (without.length > 0) setFailed({ action, machines: without });
  };

  const act = async (action: FleetMachinesAction, machines: readonly FleetMachineView[]): Promise<void> => {
    const ids = machines.map(({ machineId }) => machineId);
    if (action === 'disconnect') {
      setChosen(undefined);
      ids.forEach(leave);
      unlessUndone.add({
        id: `several:${ids.join()}`,
        covers: ids,
        message: tp('machines.several.unlinked', ids.length),
        run: async () => { await tell(action, machines); return undefined; },
      });
      return;
    }
    await actions.during(ids.map((id) => actionKey(id, action)), async () => {
      await tell(action, machines);
      await refresh();
    });
  };

  return {
    /** Missing while the person does not choose. */
    chosen,
    choose: (ids: readonly string[]) => setChosen(new Set(ids)),
    toggle: (id: string) => setChosen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    }),
    end: () => setChosen(undefined),
    act,
    failed,
    forgetFailed: () => setFailed(null),
  };
}

export type SeveralMachines = ReturnType<typeof useSeveralMachines>;
