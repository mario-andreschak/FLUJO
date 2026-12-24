'use client';

import { useState, type ReactNode } from 'react';
import { Stack } from '@mui/material';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetMachineCreationView, FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService } from '@/frontend/services/a2a';
import { FLEET_API, made } from '../api';
import { isBuilding } from '../creations';
import FleetProblemAlert from '../FleetProblemAlert';
import TeamDetails from '../teams/TeamDetails';
import type { FactoryTreeState } from '../teams/useFactoryTree';
import BuildingDetails from './BuildingDetails';
import MachineDetails from './MachineDetails';
import { keyOf, openedOf, type Entry } from './machineOrder';
import OutsideDetails from './OutsideDetails';
import type { PageParts } from './pageParts';
import ThisComputer from './ThisComputer';
import type { MachinesAddress } from './useMachinesAddress';

export const removedAgent = (id: string) => `outside:${id}`;
export const removedBuild = (creationId: string) => `build:${creationId}`;

/** Whatever the person opened: this computer, another machine, one that is being made, a team or an agent of another program. */
export default function OpenedDetails({ entry, page, address, creations, factoryTree, onAgentChanged, onAgentRemoved }: {
  entry: Entry;
  page: PageParts;
  address: MachinesAddress;
  creations: readonly FleetMachineCreationView[];
  factoryTree: FactoryTreeState;
  onAgentChanged: (agent: A2APeerView) => void;
  onAgentRemoved: () => Promise<unknown>;
}) {
  const { t, formatList } = useI18n();
  const [failure, setFailure] = useState<{ of: string; problem: FleetProblem } | null>(null);
  const { actions, unlessUndone, close, say, thisMachine } = page;
  const key = keyOf(openedOf(entry, thisMachine.machineId));
  const showOnMap = () => address.showMap(true);

  const removeAgent = ({ id, name }: A2APeerView) => {
    close();
    unlessUndone.add({
      id: removedAgent(id),
      message: t('fleet.outside.removed', { name }),
      run: async () => {
        try {
          const modelsLeft = await a2aService.deletePeer(id);
          if (modelsLeft.length > 0) say(t('fleet.outside.removedModelsLeft', { name, models: formatList(modelsLeft) }));
          return undefined;
        } catch (error) {
          return made('INTERNAL', error instanceof Error ? error.message : String(error));
        } finally {
          await onAgentRemoved();
        }
      },
    });
  };
  const removeBuild = async ({ creationId, name }: FleetMachineCreationView) => {
    const result = await actions.run(removedBuild(creationId), FLEET_API.machines, { method: 'DELETE', body: { creationId } });
    if (!result.ok) {
      setFailure({ of: key, problem: result.problem });
      return;
    }
    close();
    say(t('fleet.panel.failedBuildRemoved', { name }));
    await page.refresh();
  };

  const details = (): ReactNode => {
    if (entry.kind === 'outside') return <OutsideDetails key={key} agent={entry.agent} onChanged={onAgentChanged} onRemove={() => removeAgent(entry.agent)} />;
    if (entry.kind === 'team') return <TeamDetails key={key} team={entry.team} page={page} factoryTree={factoryTree} onProblem={(problem) => setFailure({ of: key, problem })} onShowOnMap={showOnMap} />;
    const { machine } = entry;
    if (machine.isThis) return <ThisComputer page={page} showsReach={address.part === 'reach'} onInvite={() => address.add('invite')} onShowOnMap={showOnMap} />;
    if (!isBuilding(machine)) return <MachineDetails key={key} machine={machine} page={page} onShowOnMap={showOnMap} />;
    const creation = creations.find(({ creationId }) => creationId === machine.creation.creationId);
    return creation && <BuildingDetails key={key} creation={creation} events={page.events} isRemoving={actions.isPending(removedBuild(creation.creationId))} onRemove={() => { void removeBuild(creation); }} />;
  };
  return (
    <Stack spacing={1.5}>
      {failure?.of === key && <FleetProblemAlert problem={failure.problem} />}
      {details()}
    </Stack>
  );
}
