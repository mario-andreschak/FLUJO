import type { FleetEvent } from '@/shared/types/fleet';
import { BUILDING_PREFIX } from '../creations';
import { swarmNodeId, type FleetLayout } from '../layout';

/** What travels between machines; an introduction runs from one introduced machine through this computer to the other. */
const TRAVELLING_KINDS = new Set<FleetEvent['kind']>(['rpc', 'copy', 'problem', 'machine.state', 'machine.reachable', 'machine.introduced', 'machine.named']);

/** The lines something just ran along: to or from another machine, to a team, or to a machine that is being made. */
export function litLinks({ kind, machineId, toMachineId, swarmId, creationId }: FleetEvent, { centerId, links }: FleetLayout): string[] {
  const wanted = (() => {
    if (kind === 'machine.step') return creationId ? [`link:${BUILDING_PREFIX}${creationId}`] : [];
    if (kind === 'swarm') return [`link:${toMachineId}`, ...(swarmId ? [`tether:${swarmNodeId(toMachineId ?? machineId ?? centerId, swarmId)}`] : [])];
    return TRAVELLING_KINDS.has(kind) ? [`link:${machineId}`, `link:${toMachineId}`] : [];
  })();
  return links.filter(({ id }) => wanted.includes(id)).map(({ id }) => id);
}
