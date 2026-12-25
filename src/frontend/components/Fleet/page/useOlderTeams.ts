import { useCallback, useState } from 'react';
import { readChatTeams } from '@/frontend/components/Ultrateam/api';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { FleetSwarmSummary } from '@/shared/types/fleet';
import type { UltrateamView, UltrateamViewTask } from '@/shared/types/ultrateam';

function summaryOf(team: UltrateamView, thisId: string): FleetSwarmSummary {
  const count = (column: UltrateamViewTask['column']) => team.tasks.filter((task) => task.column === column).length;
  return {
    swarmId: team.teamId,
    kind: 'ultrateam',
    machineId: thisId,
    title: team.title ?? team.goal,
    status: team.status,
    members: team.members.map(({ name, role, machineId, model }) => ({ name, role, state: 'done', machineId: machineId ?? thisId, ...(model ? { model } : {}) })),
    tasks: { open: count('todo'), working: count('doing'), review: count('review'), done: count('done') },
    conversationId: team.conversationId,
    updatedAt: new Date(team.finishedAt ?? team.createdAt).toISOString(),
  };
}

/** Teams of this workspace that finished longer ago than the machines still tell, read once somebody looks for them. */
export function useOlderTeams(thisId: string | undefined, isWanted: boolean, known: readonly FleetSwarmSummary[]): { teams: FleetSwarmSummary[]; isRead: boolean } {
  const [teams, setTeams] = useState<UltrateamView[]>();
  const load = useCallback(() => readChatTeams().then((next) => { setTeams(next); return true; }, () => false), []);
  useUpToDate(['teams'], load, { enabled: isWanted && thisId !== undefined });
  if (!isWanted || thisId === undefined || !teams) return { teams: [], isRead: false };
  const told = new Set(known.map(({ swarmId }) => swarmId));
  return { teams: teams.filter(({ teamId }) => !told.has(teamId)).map((team) => summaryOf(team, thisId)), isRead: true };
}
