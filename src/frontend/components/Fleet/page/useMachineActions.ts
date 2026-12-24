import { useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import {
  fleetActionLimitMs, type FleetMachineAction, type FleetMachineActionResult, type FleetMachineView, type FleetProblem,
} from '@/shared/types/fleet';
import { FLEET_API, fleetRequest } from '../api';
import { openMachine, reserveWindow } from '../openMachine';
import type { PageParts } from './pageParts';

const ANSWER_MARGIN_MS = 60_000;

const DOING: Record<FleetMachineAction['action'], TranslationKey> = {
  wake: 'fleet.state.waking',
  sleep: 'machines.doing.sleep',
  restart: 'machines.doing.restart',
  update: 'machines.doing.update',
  resize: 'machines.doing.resize',
  'set-power': 'machines.doing.setPower',
  delete: 'fleet.state.deleting',
};
const ACTIONS = Object.keys(DOING) as FleetMachineAction['action'][];

export function useMachineActions(machine: FleetMachineView, page: PageParts) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const { actions, unlessUndone, refresh, close, openWindow } = page;
  const { machineId, name } = machine;
  const key = (what: string) => `${machineId}:${what}`;
  const doing = ACTIONS.find((action) => actions.isPending(key(action)));

  const act = async (action: FleetMachineAction): Promise<boolean> => {
    setProblem(null);
    const result = await actions.run<FleetMachineActionResult>(key(action.action), FLEET_API.machineAction(machineId), {
      method: 'POST', body: action, timeoutMs: fleetActionLimitMs(action.action) + ANSWER_MARGIN_MS,
    });
    if (!result.ok) setProblem(result.problem);
    await refresh();
    return result.ok;
  };
  const open = async (path?: string): Promise<boolean> => {
    setProblem(null);
    const failed = await openMachine(actions, key(path ?? 'open'), machineId, reserveWindow(), openWindow, path);
    setProblem(failed);
    return !failed;
  };
  const rename = async (next: string): Promise<boolean> => {
    if (!next || next === name) return true;
    setProblem(null);
    const url = machine.isThis ? FLEET_API.thisMachine : FLEET_API.link(machineId);
    const result = await actions.run(key('rename'), url, { method: 'PATCH', body: { name: next } });
    if (!result.ok) setProblem(result.problem);
    await refresh();
    return result.ok;
  };
  const unlink = () => {
    close();
    unlessUndone.add({
      id: machineId,
      message: t('machines.unlinked', { name }),
      run: async () => {
        const result = await fleetRequest(FLEET_API.link(machineId), { method: 'DELETE', keepalive: true }, t);
        return result.ok ? undefined : result.problem;
      },
    });
  };

  return {
    act,
    open,
    rename,
    unlink,
    problem,
    isOpening: (path?: string) => actions.isPending(key(path ?? 'open')),
    /** What it was told to do and has not finished. */
    doing: doing && t(DOING[doing]),
  };
}

export type MachineActions = ReturnType<typeof useMachineActions>;
