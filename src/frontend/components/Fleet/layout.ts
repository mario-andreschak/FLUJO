/** Where every machine and team sits on the map of the machines, and the lines between them. */
import type {
  FleetMachineKind,
  FleetMachineView,
  FleetRoute,
  FleetSwarmMemberSummary,
  FleetSwarmSummary,
} from '@/shared/types/fleet';

export interface Vec {
  x: number;
  y: number;
}

/** Where they run decides who stands beside whom around this computer. */
const PLACE_ORDER: Record<FleetMachineKind, number> = { desktop: 0, server: 0, docker: 1, modal: 2, runpod: 3, fly: 4 };

export interface MapMachineNode {
  kind: 'machine';
  id: string;
  machineId: string;
  x: number;
  y: number;
  r: number;
  machine: FleetMachineView;
}

export interface MapSwarmNode {
  kind: 'swarm';
  id: string;
  machineId: string;
  swarmId: string;
  x: number;
  y: number;
  /** Radius of the whole constellation (clicks inside it select the swarm). */
  r: number;
  swarm: FleetSwarmSummary;
}

export interface MapAgentNode {
  kind: 'agent';
  id: string;
  machineId: string;
  swarmId: string;
  swarmNodeId: string;
  x: number;
  y: number;
  r: number;
  lead: boolean;
  member: FleetSwarmMemberSummary;
}

export type MapNode = MapMachineNode | MapSwarmNode | MapAgentNode;

/** A curve from this machine to a linked one, or from a machine to one of its swarms. */
export interface MapLink {
  id: string;
  kind: 'machine' | 'swarm';
  fromId: string;
  toId: string;
  from: Vec;
  control: Vec;
  to: Vec;
  route: FleetRoute;
}

export interface FleetLayout {
  nodes: MapNode[];
  byId: Map<string, MapNode>;
  links: MapLink[];
  /** How far out each ring is, from the inside. */
  rings: number[];
  centerId: string;
}

export const THIS_MACHINE_RADIUS = 46;
export const MACHINE_RADIUS = 26;
const AGENT_RADIUS = 5;
const LEAD_RADIUS = 7.5;
const RING_MARGIN = 54;
/** Room for one machine and the start of its name. */
const MACHINE_ROOM = 140;
/** Room under a machine for its name and state line, in world units. */
const LABEL_ROOM = 46;
/** Teams beside a machine keep clear of the line to it. */
const WIDEST_FAN = (Math.PI * 4) / 3;

export const swarmNodeId = (machineId: string, swarmId: string) => `swarm:${machineId}:${swarmId}`;
const agentNodeId = (machineId: string, swarmId: string, name: string) => `agent:${machineId}:${swarmId}:${name}`;

/** Radius of a swarm's constellation for its member count. */
function constellationRadius(members: number): number {
  if (members <= 1) return 14;
  return Math.min(46, 16 + members * 4.5);
}

function isLead(member: FleetSwarmMemberSummary, index: number, members: FleetSwarmMemberSummary[]): boolean {
  const leadIndex = members.findIndex((candidate) => /lead|operator|chief|captain/i.test(candidate.role));
  return leadIndex >= 0 ? index === leadIndex : index === 0;
}

/** Agents of a swarm around its centre: the lead in the middle, the others on a circle. */
function placeAgents(swarm: FleetSwarmSummary, center: Vec, machineId: string, swarmNode: string): MapAgentNode[] {
  const members = swarm.members;
  const radius = constellationRadius(members.length);
  const others = members.filter((member, index) => !isLead(member, index, members)).length;
  let placed = 0;
  return members.map((member, index) => {
    const lead = isLead(member, index, members);
    let position = center;
    if (!lead) {
      const angle = -Math.PI / 2 + (placed / others) * Math.PI * 2;
      placed += 1;
      const reach = (radius - 6) * (others > 6 && placed % 2 === 0 ? 0.7 : 1);
      position = { x: center.x + Math.cos(angle) * reach, y: center.y + Math.sin(angle) * reach };
    }
    return {
      kind: 'agent' as const,
      id: agentNodeId(machineId, swarm.swarmId, member.name),
      machineId,
      swarmId: swarm.swarmId,
      swarmNodeId: swarmNode,
      x: position.x,
      y: position.y,
      r: lead ? LEAD_RADIUS : AGENT_RADIUS,
      lead,
      member,
    };
  });
}

/** How far a machine's swarms reach out from the machine's centre. */
function swarmReach(swarms: FleetSwarmSummary[], machineRadius: number): number {
  if (swarms.length === 0) return machineRadius;
  return fanOf(swarms, machineRadius).distance + widestOf(swarms) + LABEL_ROOM + 2;
}

const widestOf = (swarms: FleetSwarmSummary[]) => Math.max(...swarms.map((swarm) => constellationRadius(swarm.members.length)));

/** The teams beside a machine stand in a fan. The more there are, the further out they stand, so none covers another. */
function fanOf(swarms: FleetSwarmSummary[], machineRadius: number): { step: number; distance: number } {
  const widest = widestOf(swarms);
  const close = machineRadius + 20 + widest;
  if (swarms.length < 2) return { step: 0, distance: close };
  const apart = 2 * widest + 8;
  const step = Math.min(2 * Math.asin(Math.min(1, apart / (2 * close))), WIDEST_FAN / (swarms.length - 1));
  return { step, distance: Math.max(close, apart / (2 * Math.sin(step / 2))) };
}

/** Extra distance for a swarm hanging below its machine, so it clears the machine's name. */
const labelClearance = (angle: number) => LABEL_ROOM * Math.max(0, Math.sin(angle));

/** The smallest angle between two directions, 0…π. */
function angleBetween(a: number, b: number): number {
  const turn = Math.PI * 2;
  const difference = (((a - b) % turn) + turn) % turn;
  return Math.min(difference, turn - difference);
}

/**
 * The first angle of a ring's machines. Rings start at different angles so machines don't line up behind the ones
 * on the ring inside; a machine is never put straight below the centre, where this machine's name is.
 */
function ringPhase(ringIndex: number, count: number, inside: number[] = []): number {
  const start = -Math.PI / 2 + ringIndex * 0.95 + (count === 1 ? 0.35 : 0);
  const below = Math.PI / 2;
  const score = (phase: number) => {
    const angles = Array.from({ length: count }, (_, index) => phase + (index / count) * Math.PI * 2);
    const clearOfName = Math.min(...angles.map((angle) => angleBetween(angle, below))) / 0.4;
    const clearOfInside = inside.length ? Math.min(...angles.flatMap((angle) => inside.map((other) => angleBetween(angle, other)))) / 0.3 : Infinity;
    return Math.min(1, clearOfName, clearOfInside);
  };
  let best = start;
  for (let shift = 0; shift <= (Math.PI * 2) / count; shift += 0.05) {
    if (score(start + shift) >= 1) return start + shift;
    if (score(start + shift) > score(best)) best = start + shift;
  }
  return best;
}

/** Swarm centres around a machine: outward along `direction`, fanned out when there are several. */
export function placeSwarms(machine: Vec, machineRadius: number, direction: number, swarms: FleetSwarmSummary[], fullCircle = false): Vec[] {
  if (swarms.length === 0) return [];
  if (fullCircle) {
    const reach = machineRadius + 26 + Math.max(...swarms.map((swarm) => constellationRadius(swarm.members.length)));
    return swarms.map((_, index) => {
      const angle = direction + (index / swarms.length) * Math.PI * 2;
      return { x: machine.x + Math.cos(angle) * reach, y: machine.y + Math.sin(angle) * reach };
    });
  }
  const fan = fanOf(swarms, machineRadius);
  return swarms.map((_, index) => {
    const angle = direction + (index - (swarms.length - 1) / 2) * fan.step;
    const distance = fan.distance + labelClearance(angle);
    return { x: machine.x + Math.cos(angle) * distance, y: machine.y + Math.sin(angle) * distance };
  });
}

export function byName(a: FleetMachineView, b: FleetMachineView): number {
  return a.name.localeCompare(b.name) || a.machineId.localeCompare(b.machineId);
}

/** A curve that bends a little to one side, so links read as orbits rather than spokes. */
export function curveBetween(from: Vec, to: Vec, bend = 0.14): Vec {
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return { x: mx - dy * bend, y: my + dx * bend };
}

/** The swarms a machine hosts: its own list and the overview's, each once. */
function swarmsOf(machine: FleetMachineView, allSwarms: FleetSwarmSummary[]): FleetSwarmSummary[] {
  const seen = new Set<string>();
  const result: FleetSwarmSummary[] = [];
  for (const swarm of [...machine.swarms, ...allSwarms.filter((candidate) => candidate.machineId === machine.machineId)]) {
    if (seen.has(swarm.swarmId)) continue;
    seen.add(swarm.swarmId);
    result.push(swarm);
  }
  return result;
}

/** The width a machine and its teams need on their ring. */
function roomOf(teams: FleetSwarmSummary[]): number {
  const beside = (swarmReach(teams, MACHINE_RADIUS) - MACHINE_RADIUS) * (teams.length > 1 ? 1.6 : 1);
  return Math.max(MACHINE_ROOM, beside + 24);
}

/** How many machines, from the first on, find room on a ring; always one, so every machine gets a place. */
function countThatFits(rooms: number[], radius: number): number {
  let widest = 0;
  const tooMany = rooms.findIndex((room, index) => {
    widest = Math.max(widest, room);
    return widest * (index + 1) > 2 * Math.PI * radius;
  });
  return tooMany < 0 ? rooms.length : Math.max(1, tooMany);
}

/**
 * This computer in the middle and the others around it, those that run at the same place beside each other. A ring
 * starts only when the one inside is full, so few machines stand close and large. Teams stand outside their machine.
 */
export function layoutFleet(thisMachine: FleetMachineView, machines: FleetMachineView[], allSwarms: FleetSwarmSummary[] = []): FleetLayout {
  const nodes: MapNode[] = [];
  const links: MapLink[] = [];
  const rings: number[] = [];

  const placeMachine = (machine: FleetMachineView, at: Vec, r: number): MapMachineNode => {
    const node: MapMachineNode = { kind: 'machine', id: machine.machineId, machineId: machine.machineId, ...at, r, machine };
    nodes.push(node);
    return node;
  };
  const placeTeam = (host: MapMachineNode, swarm: FleetSwarmSummary, at: Vec): number => {
    const id = swarmNodeId(host.machineId, swarm.swarmId);
    const r = constellationRadius(swarm.members.length);
    nodes.push({ kind: 'swarm', id, machineId: host.machineId, swarmId: swarm.swarmId, ...at, r, swarm }, ...placeAgents(swarm, at, host.machineId, id));
    links.push({ id: `tether:${id}`, kind: 'swarm', fromId: host.id, toId: id, from: host, control: curveBetween(host, at, 0.08), to: at, route: 'local' });
    return Math.hypot(at.x, at.y) + r;
  };

  const center = placeMachine(thisMachine, { x: 0, y: 0 }, THIS_MACHINE_RADIUS);
  const ownTeams = swarmsOf(thisMachine, allSwarms);
  const ownPlaces = placeSwarms(center, THIS_MACHINE_RADIUS, -Math.PI / 4, ownTeams, true);
  let reached = Math.max(THIS_MACHINE_RADIUS + LABEL_ROOM, ...ownTeams.map((team, index) => placeTeam(center, team, ownPlaces[index]) + 16));

  let waiting = machines
    .filter(({ machineId }) => machineId !== thisMachine.machineId)
    .sort((a, b) => PLACE_ORDER[a.kind] - PLACE_ORDER[b.kind] || byName(a, b))
    .map((machine) => ({ machine, teams: swarmsOf(machine, allSwarms) }));
  let anglesInside: number[] = [];
  while (waiting.length > 0) {
    const radius = reached + MACHINE_RADIUS + RING_MARGIN;
    const here = waiting.slice(0, countThatFits(waiting.map(({ teams }) => roomOf(teams)), radius));
    waiting = waiting.slice(here.length);
    const phase = ringPhase(rings.length, here.length, anglesInside);
    anglesInside = here.map((_, index) => phase + (index / here.length) * Math.PI * 2);
    rings.push(radius);
    here.forEach(({ machine, teams }, index) => {
      const angle = anglesInside[index];
      const node = placeMachine(machine, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius }, MACHINE_RADIUS);
      links.push({
        id: `link:${machine.machineId}`, kind: 'machine', fromId: thisMachine.machineId, toId: machine.machineId,
        from: center, control: curveBetween(center, node, 0.12), to: node, route: machine.route,
      });
      placeSwarms(node, MACHINE_RADIUS, angle, teams).forEach((at, team) => { placeTeam(node, teams[team], at); });
    });
    reached = radius + Math.max(MACHINE_RADIUS + LABEL_ROOM, ...here.map(({ teams }) => swarmReach(teams, MACHINE_RADIUS)));
  }

  return { nodes, byId: new Map(nodes.map((node) => [node.id, node] as const)), links, rings, centerId: thisMachine.machineId };
}
