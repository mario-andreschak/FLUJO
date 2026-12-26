'use client';

import type { MoreMenuItem } from '@/frontend/components/ui';
import UltrateamTeamView from '@/frontend/components/Ultrateam/UltrateamTeamView';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetProblem, FleetSwarmSummary } from '@/shared/types/fleet';
import { chatPath, openMachine, reserveWindow } from '../openMachine';
import type { PageParts } from '../page/pageParts';
import { progressOf, teamState, teamWho } from '../page/teamWords';
import FactoryTeam from './FactoryTeam';
import FactoryTeamThere from './FactoryTeamThere';
import FactoryTree from './FactoryTree';
import { FACTORY_TREE, type FactoryTreeState } from './useFactoryTree';

/** What stands beside the list for a team: its board, whatever kind of team it is. */
export default function TeamDetails({ team, page, factoryTree, onProblem, onShowOnMap }: {
  team: FleetSwarmSummary;
  page: PageParts;
  factoryTree: FactoryTreeState;
  onProblem: (problem: FleetProblem) => void;
  onShowOnMap?: () => void;
}) {
  const words = useI18n();
  const { t } = words;
  const { thisMachine, actions, refresh, nameOf, openWindow } = page;
  const { swarmId, machineId, workspace, conversationId } = team;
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
  const about = teamWho(team, thisMachine.machineId, nameOf, words);
  const chat = conversationId && chatPath(conversationId, workspace);
  const more: MoreMenuItem[] = [
    ...(chat ? [{ key: 'chat', label: t('fleet.swarm.openChat'), ...(isHere ? { href: chat } : { onSelect: () => { void openThere(chat); }, onlyLooks: true }) }] : []),
    ...(onShowOnMap ? [{ key: 'map', label: t('machines.showOnMap'), onSelect: onShowOnMap, onlyLooks: true }] : []),
  ];
  return (
    <UltrateamTeamView
      key={`${machineId}:${swarmId}`}
      teamId={swarmId}
      workspace={workspace}
      machineId={isHere ? undefined : machineId}
      title={team.title}
      about={about}
      lastKnown={team.asOf ? { at: team.asOf, state: teamState(team, words).text, tasks: progressOf(team) } : undefined}
      more={more}
      onChanged={() => { void refresh(); }}
    />
  );
}
