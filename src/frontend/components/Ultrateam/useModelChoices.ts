import { useEffect, useMemo, useState } from 'react';
import type { UltrateamModelChoice } from '@/shared/types/ultrateam';
import { readModelChoices, type ModelSource } from './api';
import type { TeamMachines } from './useTeam';
import { reasonOf } from '@/frontend/utils/request';

/** No machine id stands for the machine that hosts the team (#1894). */
export const TEAM_MACHINE = '';

/**
 * Whose AIs to read for a member's machine: the team's own machine, this machine (no id), a machine linked here, or a
 * machine only the team's machine reaches (read through it).
 */
function modelSource(machineId: string, where: Pick<TeamMachines, 'place' | 'thisMachineId' | 'linkedHere'>): ModelSource {
  const host = where.place.machineId;
  if (machineId === TEAM_MACHINE) return host ? { machineId: host } : {};
  if (machineId === where.thisMachineId) return {};
  return host && !where.linkedHere.includes(machineId) ? { machineId, through: host } : { machineId };
}

export interface ModelChoices {
  choices: Record<string, UltrateamModelChoice[]>;
  problems: Record<string, string>;
}

/** The AIs of each machine, read once per machine while the members are shown. */
export function useModelChoices(machineIds: string[], where: TeamMachines): ModelChoices {
  const [state, setState] = useState<ModelChoices>({ choices: {}, problems: {} });
  const wanted = useMemo(() => [...new Set(machineIds)].sort().join('|'), [machineIds]);
  const host = where.place.machineId;
  const { thisMachineId } = where;
  const linkedHere = where.linkedHere.join('|');
  useEffect(() => {
    let isCurrent = true;
    for (const machineId of wanted.split('|')) {
      void readModelChoices(modelSource(machineId, { place: { machineId: host }, thisMachineId, linkedHere: linkedHere.split('|') })).then(
        (models) => { if (isCurrent) setState((now) => ({ choices: { ...now.choices, [machineId]: models }, problems: { ...now.problems, [machineId]: '' } })); },
        (error) => { if (isCurrent) setState((now) => ({ ...now, problems: { ...now.problems, [machineId]: reasonOf(error) } })); },
      );
    }
    return () => { isCurrent = false; };
  }, [wanted, host, thisMachineId, linkedHere]);
  return state;
}
