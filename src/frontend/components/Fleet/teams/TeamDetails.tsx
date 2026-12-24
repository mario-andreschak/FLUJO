'use client';

import type { MoreMenuItem } from '@/frontend/components/ui';
import UltrateamTeamView from '@/frontend/components/Ultrateam/UltrateamTeamView';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetProblem, FleetSwarmSummary } from '@/shared/types/fleet';
import { FLEET_API, fleetRequest } from '../api';
import { chatPath, openMachine, reserveWindow } from '../openMachine';
import type { PageParts } from '../page/pageParts';
import { teamWho } from '../page/teamWords';
import FactoryTeam from './FactoryTeam';
import FactoryTeamThere from './FactoryTeamThere';
import FactoryTree from './FactoryTree';
import { FACTORY_TREE, type FactoryTreeState } from './useFactoryTree';

export const stoppedTeam = (teamId: string) => `team:${teamId}`;

/** What stands beside the list for a team: its board, whatever kind of team it is. */
export default function TeamDetails({ team, page, factoryTree, onProblem, onShowOnMap }: {
  team: FleetSwarmSummary;
  page: PageParts;
  factoryTree: FactoryTreeState;
  onProblem: (problem: FleetProblem) => void;
  onShowOnMap: () => void;
}) {
  const words = useI18n();
  const { t } = words;
  const { thisMachine, actions, unlessUndone, refresh, nameOf, openWindow } = page;
  const { swarmId, machineId, workspace, conversationId, title } = team;
  if (swarmId === FACTORY_TREE) return <FactoryTree tree={factoryTree} />;
  const isHere = machineId === thisMachine.machineId;
  if (team.kind === 'factory-fleet' && isHere) return <FactoryTeam key={swarmId} fleetId={swarmId} />;

  const openingKey = `${machineId}:open-team`;
  const openThere = async (path: string) => {
    const problem = await openMachine(actions, openingKey, machineId, reserveWindow(), openWindow, path);
    if (problem) onProblem(problem);
  };
  if (team.kind === 'factory-fleet') {
    return <FactoryTeamThere team={team} page={page} isOpening={actions.isPending(openingKey)} onOpen={() => { void openThere(`/fleet?team=${encodeURIComponent(swarmId)}`); }} />;
  }
  const chat = conversationId && chatPath(conversationId, workspace);
  const more: MoreMenuItem[] = [
    ...(chat ? [{ key: 'chat', label: t('fleet.swarm.openChat'), ...(isHere ? { href: chat } : { onSelect: () => { void openThere(chat); } }) }] : []),
    { key: 'map', label: t('machines.showOnMap'), onSelect: onShowOnMap },
  ];
  const stop = (pause: () => Promise<boolean>) => {
    const url = isHere ? FLEET_API.team(swarmId, workspace) : FLEET_API.machineTeam(machineId, swarmId, workspace);
    const paused = team.status === 'paused' ? Promise.resolve(false) : pause();
    unlessUndone.add({
      id: stoppedTeam(swarmId),
      message: t('fleet.swarm.stoppedNotice', { name: title }),
      run: async () => {
        const result = await fleetRequest(url, { method: 'PATCH', body: { action: 'stop' }, keepalive: true }, t);
        return result.ok ? undefined : result.problem;
      },
      undo: () => {
        void paused.then(async (isPausedByThis) => {
          if (!isPausedByThis) return;
          const result = await actions.run(`resume:${swarmId}`, url, { method: 'PATCH', body: { action: 'resume' } });
          if (!result.ok) onProblem(result.problem);
          await refresh();
        });
      },
    });
  };
  return (
    <UltrateamTeamView
      key={`${machineId}:${swarmId}`}
      teamId={swarmId}
      workspace={workspace}
      machineId={isHere ? undefined : machineId}
      about={teamWho(team, thisMachine.machineId, nameOf, words)}
      more={more}
      onStop={stop}
      onChanged={() => { void refresh(); }}
    />
  );
}
