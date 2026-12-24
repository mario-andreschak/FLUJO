import { useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetMachineView, FleetMachinesAction, FleetMachinesActionResult, FleetProblem } from '@/shared/types/fleet';
import { FLEET_API, fleetRequest } from '../api';
import { CONTROL_KEYS } from '../fleetText';
import type { PageParts } from './pageParts';
import { actionTimeoutMs } from './useMachineActions';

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
export function useSeveralMachines({ refresh, unlessUndone, leave, say }: Pick<PageParts, 'refresh' | 'unlessUndone' | 'leave' | 'say'>) {
  const { t, tp } = useI18n();
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<FailedOnSome | null>(null);

  /** Answers on how many it worked. */
  const tell = async (action: FleetMachinesAction, machines: readonly FleetMachineView[]): Promise<number> => {
    setFailed(null);
    const result = await fleetRequest<FleetMachinesActionResult>(FLEET_API.machinesAction, {
      method: 'POST',
      body: { action, machineIds: machines.map(({ machineId }) => machineId) },
      ...(action === 'disconnect' ? { keepalive: true } : { timeoutMs: actionTimeoutMs(action) }),
    }, t);
    const problems = new Map(result.ok ? result.data.results.map(({ machineId, problem }) => [machineId, problem]) : machines.map(({ machineId }) => [machineId, result.problem]));
    const without = machines.flatMap(({ machineId, name }) => {
      const problem = problems.get(machineId);
      return problem ? [{ name, problem }] : [];
    });
    if (without.length > 0) setFailed({ action, machines: without });
    return machines.length - without.length;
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
    setBusy((now) => new Set([...now, ...ids]));
    const count = await tell(action, machines);
    await refresh();
    setBusy((now) => new Set([...now].filter((id) => !ids.includes(id))));
    if (count > 0) say(tp('machines.several.done', count, { what: t(SEVERAL_LABELS[action]) }));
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
    isBusy: (id: string) => busy.has(id),
    failed,
    forgetFailed: () => setFailed(null),
  };
}

export type SeveralMachines = ReturnType<typeof useSeveralMachines>;
