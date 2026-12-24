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

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Machines are grouped by where they run; each group present gets its own orbit ring. */
export type MachineGroup = 'desktop' | 'docker' | 'modal' | 'runpod' | 'fly';
export const MACHINE_GROUPS: readonly MachineGroup[] = ['desktop', 'docker', 'modal', 'runpod', 'fly'];

export function machineGroup(kind: FleetMachineKind): MachineGroup {
  return kind === 'desktop' || kind === 'server' ? 'desktop' : kind;
}

export interface MapMachineNode {
  kind: 'machine';
  id: string;
  machineId: string;
  x: number;
  y: number;
  r: number;
  /** -1 for this machine (the centre), else the ring index. */
  ring: number;
  angle: number;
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

export interface MapRing {
  group: MachineGroup;
  index: number;
  radius: number;
  count: number;
  /** Room for the name of one machine beside the next on this ring. */
  nameRoom: number;
  /** Where on the ring its name tag sits: as far from the ring's machines as possible. */
  labelAngle: number;
}

export interface FleetLayout {
  nodes: MapNode[];
  byId: Map<string, MapNode>;
  links: MapLink[];
  rings: MapRing[];
  bounds: Bounds;
  centerId: string;
}

export const THIS_MACHINE_RADIUS = 46;
export const MACHINE_RADIUS = 26;
const AGENT_RADIUS = 5;
const LEAD_RADIUS = 7.5;
const RING_MARGIN = 54;
const MIN_RING_GAP = 96;
const MACHINE_SPACING_EXTRA = 34;
/** Room under a machine for its name and state line, in world units. */
const LABEL_ROOM = 46;
export const NAME_ROOM = 240;
const NAME_GAP = 8;

export const swarmNodeId = (machineId: string, swarmId: string) => `swarm:${machineId}:${swarmId}`;
export const agentNodeId = (machineId: string, swarmId: string, name: string) => `agent:${machineId}:${swarmId}:${name}`;

/** Radius of a swarm's constellation for its member count. */
export function constellationRadius(members: number): number {
  if (members <= 1) return 14;
  return Math.min(46, 16 + members * 4.5);
}

function isLead(member: FleetSwarmMemberSummary, index: number, members: FleetSwarmMemberSummary[]): boolean {
  const leadIndex = members.findIndex((candidate) => /lead|operator|chief|captain/i.test(candidate.role));
  return leadIndex >= 0 ? index === leadIndex : index === 0;
}

/** Agents of a swarm around its centre: the lead in the middle, the others on a circle. */
export function placeAgents(swarm: FleetSwarmSummary, center: Vec, machineId: string, swarmNode: string): MapAgentNode[] {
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
  return machineRadius + 22 + LABEL_ROOM + Math.max(...swarms.map((swarm) => constellationRadius(swarm.members.length) * 2));
}

/** Extra distance for a swarm hanging below its machine, so it clears the machine's name. */
const labelClearance = (angle: number) => LABEL_ROOM * Math.max(0, Math.sin(angle));

/** The smallest angle between two directions, 0…π. */
export function angleBetween(a: number, b: number): number {
  const turn = Math.PI * 2;
  const difference = (((a - b) % turn) + turn) % turn;
  return Math.min(difference, turn - difference);
}

/**
 * Where a ring's name tag goes: the spot on the ring farthest from its machines, leaning to the upper left (where
 * the eye starts) when several spots are equally free.
 */
export function ringLabelAngle(memberAngles: number[]): number {
  const preferred = -Math.PI / 2 - 0.6;
  let best = preferred;
  let bestScore = -Infinity;
  for (let step = 0; step < 72; step += 1) {
    const angle = -Math.PI + (step / 72) * Math.PI * 2;
    const room = memberAngles.length ? Math.min(...memberAngles.map((member) => angleBetween(angle, member))) : Math.PI;
    const score = Math.min(room, 1.1) - angleBetween(angle, preferred) * 0.05;
    if (score > bestScore) {
      bestScore = score;
      best = angle;
    }
  }
  return best;
}

/**
 * The first angle of a ring's machines. Rings start at different angles so machines don't line up behind the ones
 * on the ring inside; a machine is never put straight below the centre, where this machine's name is.
 */
export function ringPhase(ringIndex: number, count: number, inside: number[] = []): number {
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
  const fan = Math.min(1.25, 0.62 * (swarms.length - 1));
  return swarms.map((swarm, index) => {
    const offset = swarms.length === 1 ? 0 : -fan / 2 + (fan * index) / (swarms.length - 1);
    const angle = direction + offset;
    const distance = machineRadius + 20 + constellationRadius(swarm.members.length) + labelClearance(angle);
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
export function swarmsOf(machine: FleetMachineView, allSwarms: FleetSwarmSummary[]): FleetSwarmSummary[] {
  const seen = new Set<string>();
  const result: FleetSwarmSummary[] = [];
  for (const swarm of [...machine.swarms, ...allSwarms.filter((candidate) => candidate.machineId === machine.machineId)]) {
    if (seen.has(swarm.swarmId)) continue;
    seen.add(swarm.swarmId);
    result.push(swarm);
  }
  return result;
}

function grow(bounds: Bounds, x: number, y: number, r: number): void {
  bounds.minX = Math.min(bounds.minX, x - r);
  bounds.minY = Math.min(bounds.minY, y - r);
  bounds.maxX = Math.max(bounds.maxX, x + r);
  bounds.maxY = Math.max(bounds.maxY, y + r);
}

/**
 * Lays out the whole fleet: this machine in the middle, one orbit ring per group (desktop, Docker, Modal, RunPod,
 * Fly) in that order, machines spread evenly on their ring, swarms as constellations just outside their machine.
 * Rings grow so neither machines nor their swarms overlap, whatever the counts.
 */
export function layoutFleet(thisMachine: FleetMachineView, machines: FleetMachineView[], allSwarms: FleetSwarmSummary[] = []): FleetLayout {
  const nodes: MapNode[] = [];
  const links: MapLink[] = [];
  const rings: MapRing[] = [];
  const bounds: Bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const center: Vec = { x: 0, y: 0 };

  const centerNode: MapMachineNode = {
    kind: 'machine', id: thisMachine.machineId, machineId: thisMachine.machineId, x: 0, y: 0,
    r: THIS_MACHINE_RADIUS, ring: -1, angle: 0, machine: thisMachine,
  };
  nodes.push(centerNode);
  grow(bounds, 0, 0, THIS_MACHINE_RADIUS + LABEL_ROOM);

  const ownSwarms = swarmsOf(thisMachine, allSwarms);
  const ownCenters = placeSwarms(center, THIS_MACHINE_RADIUS, -Math.PI / 2 + Math.PI / 4, ownSwarms, true);
  let innerReach = THIS_MACHINE_RADIUS + LABEL_ROOM;
  ownSwarms.forEach((swarm, index) => {
    const at = ownCenters[index];
    const id = swarmNodeId(thisMachine.machineId, swarm.swarmId);
    const radius = constellationRadius(swarm.members.length);
    nodes.push({ kind: 'swarm', id, machineId: thisMachine.machineId, swarmId: swarm.swarmId, x: at.x, y: at.y, r: radius, swarm });
    nodes.push(...placeAgents(swarm, at, thisMachine.machineId, id));
    links.push({ id: `tether:${id}`, kind: 'swarm', fromId: thisMachine.machineId, toId: id, from: center, control: curveBetween(center, at, 0.08), to: at, route: 'local' });
    innerReach = Math.max(innerReach, Math.hypot(at.x, at.y) + radius + 16);
    grow(bounds, at.x, at.y, radius + 24);
  });

  const others = machines.filter((machine) => machine.machineId !== thisMachine.machineId);
  const groups = MACHINE_GROUPS
    .map((group) => ({ group, members: others.filter((machine) => machineGroup(machine.kind) === group).sort(byName) }))
    .filter((entry) => entry.members.length > 0);

  let previousOuter = innerReach;
  let insideAngles: number[] = [];
  groups.forEach(({ group, members }, ringIndex) => {
    const swarmLists = members.map((machine) => swarmsOf(machine, allSwarms));
    const outward = Math.max(...swarmLists.map((swarms) => swarmReach(swarms, MACHINE_RADIUS)), MACHINE_RADIUS + LABEL_ROOM);
    const widths = swarmLists.map((swarms) => (swarmReach(swarms, MACHINE_RADIUS) - MACHINE_RADIUS) * (swarms.length > 1 ? 1.6 : 1));
    const tangential = Math.max(MACHINE_RADIUS * 2 + MACHINE_SPACING_EXTRA, ...widths);
    const fitsCount = (members.length * (tangential + 24)) / (Math.PI * 2);
    const radius = Math.max(previousOuter + MACHINE_RADIUS + RING_MARGIN, previousOuter + MIN_RING_GAP, fitsCount);
    const phase = ringPhase(ringIndex, members.length, insideAngles);
    const memberAngles = members.map((_, index) => phase + (index / members.length) * Math.PI * 2);
    insideAngles = memberAngles;
    rings.push({ group, index: ringIndex, radius, count: members.length, nameRoom: Math.min(NAME_ROOM, (2 * Math.PI * radius) / members.length - NAME_GAP), labelAngle: ringLabelAngle(memberAngles) });

    members.forEach((machine, index) => {
      const angle = memberAngles[index];
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      const node: MapMachineNode = { kind: 'machine', id: machine.machineId, machineId: machine.machineId, x, y, r: MACHINE_RADIUS, ring: ringIndex, angle, machine };
      nodes.push(node);
      grow(bounds, x, y, MACHINE_RADIUS + LABEL_ROOM);
      links.push({
        id: `link:${machine.machineId}`, kind: 'machine', fromId: thisMachine.machineId, toId: machine.machineId,
        from: center, control: curveBetween(center, node, 0.12), to: node, route: machine.route,
      });
      const swarms = swarmLists[index];
      const centers = placeSwarms(node, MACHINE_RADIUS, angle, swarms);
      swarms.forEach((swarm, swarmIndex) => {
        const at = centers[swarmIndex];
        const id = swarmNodeId(machine.machineId, swarm.swarmId);
        const swarmRadius = constellationRadius(swarm.members.length);
        nodes.push({ kind: 'swarm', id, machineId: machine.machineId, swarmId: swarm.swarmId, x: at.x, y: at.y, r: swarmRadius, swarm });
        nodes.push(...placeAgents(swarm, at, machine.machineId, id));
        links.push({ id: `tether:${id}`, kind: 'swarm', fromId: machine.machineId, toId: id, from: node, control: curveBetween(node, at, 0.08), to: at, route: 'local' });
        grow(bounds, at.x, at.y, swarmRadius + 24);
      });
    });
    previousOuter = radius + outward;
  });

  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  return { nodes, byId, links, rings, bounds, centerId: thisMachine.machineId };
}
