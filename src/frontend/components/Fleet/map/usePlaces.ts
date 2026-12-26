import { useMemo } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import { STATE_KEYS } from '../fleetText';
import { layoutFleet, type FleetLayout } from '../layout';
import { keyOf, openedOf, type Everything } from '../page/machineOrder';
import { machineName, type Shown, type Words } from '../page/machineWords';
import { teamState } from '../page/teamWords';
import type { Opened } from '../page/useMachinesAddress';
import { hasRoomForAllNames, type PlaceOnMap } from './names';

export interface WhatIsOnMap extends Pick<Everything, 'thisMachine' | 'machines' | 'teams'> {
  openKey?: string;
  hrefOf: (opened: Opened) => string;
  stateOf: (machine: FleetMachineView) => Shown;
}

function layoutOf({ thisMachine, machines, teams, openKey }: Pick<WhatIsOnMap, 'thisMachine' | 'machines' | 'teams' | 'openKey'>, words: Words): FleetLayout {
  const isOnMap = (team: FleetSwarmSummary) => !teamState(team, words).isOver || keyOf(openedOf({ kind: 'team', team }, thisMachine.machineId)) === openKey;
  return layoutFleet(thisMachine, [...machines], teams.filter(isOnMap));
}

function placesOf(layout: FleetLayout, { thisMachine, openKey, hrefOf, stateOf }: Pick<WhatIsOnMap, 'thisMachine' | 'openKey' | 'hrefOf' | 'stateOf'>, words: Words): PlaceOnMap[] {
  const members = Map.groupBy(layout.nodes.filter((node) => node.kind === 'agent'), ({ swarmNodeId }) => swarmNodeId);
  return layout.nodes.flatMap((place): PlaceOnMap[] => {
    if (place.kind === 'agent') return [];
    const opened = openedOf(place.kind === 'machine' ? { kind: 'machine', machine: place.machine } : { kind: 'team', team: place.swarm }, thisMachine.machineId);
    const shared = { id: place.id, x: place.x, y: place.y, r: place.r, opened, href: hrefOf(opened), isOpen: keyOf(opened) === openKey };
    if (place.kind === 'machine') {
      const shown = stateOf(place.machine);
      const brief = words.t(STATE_KEYS[shown.state === 'failed' ? 'failed' : place.machine.state]);
      return [{ ...shared, name: machineName(place.machine, words), shown, brief, isThis: place.machine.isThis, machine: place.machine }];
    }
    const shown = teamState(place.swarm, words);
    return [{ ...shared, name: place.swarm.title, shown, brief: shown.text, isNameAbove: place.y < (layout.byId.get(place.machineId)?.y ?? 0), members: members.get(place.id) }];
  });
}

/** Where everything stands on the map, and what is said there. */
export function usePlaces({ thisMachine, machines, teams, openKey, hrefOf, stateOf }: WhatIsOnMap) {
  const words = useI18n();
  const layout = useMemo(() => layoutOf({ thisMachine, machines, teams, openKey }, words), [thisMachine, machines, teams, openKey, words]);
  const places = useMemo(() => placesOf(layout, { thisMachine, openKey, hrefOf, stateOf }, words), [layout, thisMachine, openKey, hrefOf, stateOf, words]);
  return { layout, places };
}

const PAGE_EDGES = 34;

/** Whether every name can be read on a map as small as a phone. */
export function isReadableOnPhone(shown: WhatIsOnMap, words: Words): boolean {
  const view = { width: window.innerWidth - PAGE_EDGES, height: Math.max(360, window.innerHeight - 200) };
  return hasRoomForAllNames(placesOf(layoutOf(shown, words), shown, words), view);
}
