import { useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import {
  fleetActionLimitMs, type FleetMachineAction, type FleetMachineActionResult, type FleetMachineView, type FleetProblem,
} from '@/shared/types/fleet';
import { FLEET_API, fleetRequest } from '../api';
import { isOlderVersion } from '../fleetText';
import { openMachine, reserveWindow } from '../openMachine';
import type { FleetActionRunner } from '../useFleetAction';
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

/** What its state does not show by itself. */
const DONE: Partial<Record<FleetMachineAction['action'], TranslationKey>> = {
  restart: 'machines.did.restart',
  update: 'machines.did.update',
  resize: 'machines.did.resize',
  'set-power': 'machines.did.setPower',
  delete: 'machines.did.delete',
};

/** Told several machines at once, one is done before the others. The actions that are missing end with their own call. */
const IS_DONE: Partial<Record<FleetMachineAction['action'], (machine: FleetMachineView, thisVersion: string | undefined) => boolean>> = {
  wake: ({ state }) => state === 'online',
  sleep: ({ state }) => state === 'sleeping',
  update: ({ flujoVersion }, thisVersion) => !isOlderVersion(flujoVersion, thisVersion),
};

export const actionKey = (machineId: string, action: string) => `${machineId}:${action}`;

/** What a machine was told to do here and has not finished. */
export function doingOf({ isPending }: FleetActionRunner, machine: FleetMachineView, thisVersion: string | undefined): TranslationKey | undefined {
  const action = ACTIONS.find((name) => isPending(actionKey(machine.machineId, name)) && !IS_DONE[name]?.(machine, thisVersion));
  return action && DOING[action];
}

/** Longer than FLUJO itself works on it. */
export const actionTimeoutMs = (action: FleetMachineAction['action']) => fleetActionLimitMs(action) + ANSWER_MARGIN_MS;

export function useMachineActions(machine: FleetMachineView, page: PageParts) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const { actions, unlessUndone, refresh, leave, say, openWindow } = page;
  const { machineId, name } = machine;
  const key = (what: string) => actionKey(machineId, what);
  const doing = doingOf(actions, machine, page.thisMachine.flujoVersion);

  const act = async (action: FleetMachineAction): Promise<boolean> => {
    setProblem(null);
    const result = await actions.run<FleetMachineActionResult>(key(action.action), FLEET_API.machineAction(machineId), {
      method: 'POST', body: action, timeoutMs: actionTimeoutMs(action.action),
    });
    if (!result.ok) setProblem(result.problem);
    if (result.ok && action.action === 'delete') leave(machineId);
    await refresh();
    const done = DONE[action.action];
    if (result.ok && done) say(t(done, { name }));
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
    leave(machineId);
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
    doing: doing && t(doing),
  };
}

export type MachineActions = ReturnType<typeof useMachineActions>;
