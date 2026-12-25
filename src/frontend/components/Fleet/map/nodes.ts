import type { Node } from '@xyflow/react';
import type { FleetLayout, MapAgentNode, MapMachineNode, MapSwarmNode } from '../layout';
import type { Shown } from '../page/machineWords';
import type { Entry } from '../page/machineOrder';
import type { FleetEventListener } from '../useFleetOverview';

/** What stands at a place on the map and leads to its details. */
export interface PlaceData extends Record<string, unknown> {
  name: string;
  shown: Shown;
  href: string;
  isOpen: boolean;
  /** This computer. */
  isThis?: boolean;
  /** Room for the name, in the map's own size. */
  nameRoom: number;
  /** A team above its machine has its name above it, clear of the machine. */
  isNameAbove?: boolean;
  onOpen: () => void;
}

export type LinksNode = Node<{ layout: FleetLayout; openId?: string; subscribe: (listener: FleetEventListener) => () => void }, 'links'>;
export type MachineNode = Node<PlaceData & { place: MapMachineNode }, 'machine'>;
export type TeamNode = Node<PlaceData & { place: MapSwarmNode; members: MapAgentNode[] }, 'team'>;
export type MapNode = LinksNode | MachineNode | TeamNode;

export const entryOf = (place: MapMachineNode | MapSwarmNode): Entry =>
  place.kind === 'machine' ? { kind: 'machine', machine: place.machine } : { kind: 'team', team: place.swarm };
