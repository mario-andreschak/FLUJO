import type { FleetSwarmSummary } from '@/shared/types/fleet';
import { swarmState } from '../fleetText';
import type { Shown, Words } from './machineWords';

export interface Progress { done: number; total: number }

export function progressOf({ tasks }: FleetSwarmSummary): Progress {
  return { done: tasks.done, total: tasks.open + tasks.working + tasks.review + tasks.done };
}

const STATES = { success: 'working', warning: 'paused', error: 'failed', default: undefined } as const;

/** "Working", "Paused", "Finished" ... Whether a team still works cannot be said while its machine does not answer. */
export function teamState(team: FleetSwarmSummary, { t }: Pick<Words, 't'>): Shown & { isPaused: boolean; isOver: boolean } {
  const { label, tone, paused, over } = swarmState(team.status, t);
  if (team.asOf && tone === 'success') return { text: t('machines.state.away'), isPaused: false, isOver: false };
  return { state: STATES[tone], text: label, isPaused: paused, isOver: over };
}

/** Who works there: "Team of 4 on this computer and Workshop". */
export function teamWho(team: FleetSwarmSummary, thisId: string, nameOf: (machineId: string) => string | null, { t, tp, formatList }: Words): string {
  const count = team.members.length;
  if (team.kind === 'factory-fleet') return tp('machines.team.factory', count);
  const ids = [...new Set(team.members.map(({ machineId }) => machineId ?? team.machineId))];
  const names = ids.flatMap((id) => (id === thisId ? t('machines.onThisComputer') : nameOf(id) ?? []));
  return tp('machines.team.who', count, { machines: formatList(names) });
}
