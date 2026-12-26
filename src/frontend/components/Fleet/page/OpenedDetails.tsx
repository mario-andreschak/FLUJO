'use client';

import { useState, type ReactNode } from 'react';
import { Stack } from '@mui/material';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetMachineCreationView, FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_API } from '../api';
import { BUILDING_PREFIX, isBuilding } from '../creations';
import FleetProblemAlert from '../FleetProblemAlert';
import TeamDetails from '../teams/TeamDetails';
import type { FactoryTreeState } from '../teams/useFactoryTree';
import BuildingDetails from './BuildingDetails';
import MachineDetails from './MachineDetails';
import type { Entry } from './machineOrder';
import OutsideDetails from './OutsideDetails';
import type { PageParts } from './pageParts';
import ThisComputer from './ThisComputer';
import type { MachinesAddress } from './useMachinesAddress';

const removedBuild = (creationId: string) => `build:${creationId}`;

/** Whatever the person opened: this computer, another machine, one that is being made, a team or an agent of another program. */
export default function OpenedDetails({ entry, page, address, creations, factoryTree, onAgentChanged, onDeleteAgent }: {
  entry: Entry;
  page: PageParts;
  address: MachinesAddress;
  creations: readonly FleetMachineCreationView[];
  factoryTree: FactoryTreeState;
  onAgentChanged: (agent: A2APeerView) => void;
  onDeleteAgent: (agent: A2APeerView) => void;
}) {
  const { t } = useI18n();
  const [failure, setFailure] = useState<FleetProblem | null>(null);
  const { actions, leave, say } = page;
  const showOnMap = address.isMap ? undefined : () => address.showMap(true);

  const removeBuild = async ({ creationId, name }: FleetMachineCreationView) => {
    const result = await actions.run(removedBuild(creationId), FLEET_API.machines, { method: 'DELETE', body: { creationId } });
    if (!result.ok) {
      setFailure(result.problem);
      return;
    }
    leave(`${BUILDING_PREFIX}${creationId}`);
    say(t('fleet.panel.failedBuildRemoved', { name }));
    await page.refresh();
  };

  const details = (): ReactNode => {
    if (entry.kind === 'outside') return <OutsideDetails agent={entry.agent} onChanged={onAgentChanged} onDelete={() => onDeleteAgent(entry.agent)} />;
    if (entry.kind === 'team') return <TeamDetails team={entry.team} page={page} factoryTree={factoryTree} onProblem={setFailure} onShowOnMap={showOnMap} />;
    const { machine } = entry;
    if (machine.isThis) return <ThisComputer page={page} showsReach={address.part === 'reach'} onInvite={() => address.add('invite')} onShowOnMap={showOnMap} />;
    if (!isBuilding(machine)) return <MachineDetails machine={machine} page={page} onShowOnMap={showOnMap} />;
    const creation = creations.find(({ creationId }) => creationId === machine.creation.creationId);
    return creation && <BuildingDetails creation={creation} events={page.events} isRemoving={actions.isPending(removedBuild(creation.creationId))} onRemove={() => { void removeBuild(creation); }} />;
  };
  return (
    <Stack spacing={1.5}>
      {failure && <FleetProblemAlert problem={failure} />}
      {details()}
    </Stack>
  );
}
