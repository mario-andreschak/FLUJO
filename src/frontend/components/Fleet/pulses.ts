import type { FleetEvent } from '@/shared/types/fleet';
import { BUILDING_PREFIX } from './creations';
import { swarmNodeId, type FleetLayout } from './layout';
import type { Pulse } from './mapRender';
import { pulseColor } from './visuals';

/** How long one pulse takes to travel a link. */
export const PULSE_MS = 1_300;

/** Events that travel between machines; an introduction runs from one introduced machine through here to the other. */
const TRAVELLING_KINDS = new Set<FleetEvent['kind']>(['rpc', 'copy', 'problem', 'machine.state', 'machine.reachable', 'machine.introduced', 'machine.named']);

/**
 * Pulses for one live event, along the link(s) it travelled. A call to another machine (`toMachineId`) runs out from
 * this machine; one that came in (`machineId`) runs inwards; a call between two other machines passes through here.
 * Swarm events run on to the swarm's tether, and a creation's steps run out to the machine being built.
 */
export function pulsesFor(event: FleetEvent, layout: FleetLayout, now: number): Pulse[] {
  const color = pulseColor(event);
  const center = layout.centerId;
  const pulse = (linkId: string, reverse: boolean, delay = 0): Pulse => ({ linkId, reverse, color, startedAt: now + delay, duration: PULSE_MS });
  const hasLink = (linkId: string) => layout.links.some((link) => link.id === linkId);
  const linked = (machineId: string | undefined): machineId is string => Boolean(machineId) && machineId !== center && hasLink(`link:${machineId}`);

  if (event.kind === 'machine.step') {
    const id = event.creationId ? `link:${BUILDING_PREFIX}${event.creationId}` : null;
    return id && hasLink(id) ? [pulse(id, false)] : [];
  }
  if (event.kind === 'swarm') {
    const host = event.toMachineId ?? event.machineId ?? center;
    const travels = Boolean(event.toMachineId) && linked(host);
    const pulses = travels ? [pulse(`link:${host}`, false)] : [];
    const tether = event.swarmId ? `tether:${swarmNodeId(host, event.swarmId)}` : null;
    if (tether && hasLink(tether)) pulses.push(pulse(tether, false, travels ? PULSE_MS * 0.85 : 0));
    return pulses;
  }
  if (!TRAVELLING_KINDS.has(event.kind)) return [];
  const to = event.toMachineId;
  const from = event.machineId;
  if (to && to !== center) {
    if (from && from !== to && linked(from)) return [pulse(`link:${from}`, true), ...(linked(to) ? [pulse(`link:${to}`, false, PULSE_MS * 0.85)] : [])];
    return linked(to) ? [pulse(`link:${to}`, false)] : [];
  }
  return linked(from) ? [pulse(`link:${from}`, true)] : [];
}
