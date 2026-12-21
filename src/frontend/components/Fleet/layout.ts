/**
 * The Fleet map's geometry: where every machine, swarm and agent sits, how the camera moves and what a click
 * hits. Pure functions only, so the drawing (mapRender.ts) and the tests share one truth.
 */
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

/** `x`/`y` is the world point shown in the middle of the viewport. */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface Viewport {
  width: number;
  height: number;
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

/** The point at `t` (0…1) on a quadratic curve. */
export function pointOnCurve(link: Pick<MapLink, 'from' | 'control' | 'to'>, t: number): Vec {
  const u = 1 - t;
  return {
    x: u * u * link.from.x + 2 * u * t * link.control.x + t * t * link.to.x,
    y: u * u * link.from.y + 2 * u * t * link.control.y + t * t * link.to.y,
  };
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
    rings.push({ group, index: ringIndex, radius, count: members.length, labelAngle: ringLabelAngle(memberAngles) });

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

// ---------- Camera ----------

export const MIN_ZOOM = 0.18;
export const MAX_ZOOM = 4;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function worldToScreen(point: Vec, camera: Camera, viewport: Viewport): Vec {
  return {
    x: (point.x - camera.x) * camera.zoom + viewport.width / 2,
    y: (point.y - camera.y) * camera.zoom + viewport.height / 2,
  };
}

export function screenToWorld(point: Vec, camera: Camera, viewport: Viewport): Vec {
  return {
    x: (point.x - viewport.width / 2) / camera.zoom + camera.x,
    y: (point.y - viewport.height / 2) / camera.zoom + camera.y,
  };
}

/** Zooms by `factor` keeping the world point under `screenPoint` where it is. */
export function zoomAround(camera: Camera, factor: number, screenPoint: Vec, viewport: Viewport): Camera {
  const zoom = clampZoom(camera.zoom * factor);
  const anchor = screenToWorld(screenPoint, camera, viewport);
  return {
    zoom,
    x: anchor.x - (screenPoint.x - viewport.width / 2) / zoom,
    y: anchor.y - (screenPoint.y - viewport.height / 2) / zoom,
  };
}

export function panBy(camera: Camera, dxScreen: number, dyScreen: number): Camera {
  return { ...camera, x: camera.x - dxScreen / camera.zoom, y: camera.y - dyScreen / camera.zoom };
}

/** Space hidden behind panels on the map's edges, in screen pixels. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** A camera that shows all of `bounds` inside the visible part of the viewport. */
export function fitCamera(bounds: Bounds, viewport: Viewport, options: { padding?: number; maxZoom?: number; insets?: Insets } = {}): Camera {
  const padding = options.padding ?? 40;
  const insets = options.insets ?? NO_INSETS;
  const width = Math.max(1, viewport.width - insets.left - insets.right - padding * 2);
  const height = Math.max(1, viewport.height - insets.top - insets.bottom - padding * 2);
  const boundsWidth = Math.max(1, bounds.maxX - bounds.minX);
  const boundsHeight = Math.max(1, bounds.maxY - bounds.minY);
  const zoom = clampZoom(Math.min(width / boundsWidth, height / boundsHeight, options.maxZoom ?? 1.35));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return {
    zoom,
    x: cx - (insets.left - insets.right) / 2 / zoom,
    y: cy - (insets.top - insets.bottom) / 2 / zoom,
  };
}

/** Bounds of a machine and its swarms, for flying into it. */
export function machineBounds(layout: FleetLayout, machineId: string): Bounds | null {
  const members = layout.nodes.filter((node) => node.machineId === machineId && node.kind !== 'agent');
  if (members.length === 0) return null;
  const bounds: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const node of members) grow(bounds, node.x, node.y, node.r + (node.kind === 'machine' ? LABEL_ROOM : 30));
  return bounds;
}

/** Where the camera goes to show one node: centred in the visible part, close enough to read it. */
export function focusCamera(node: MapNode, viewport: Viewport, current: Camera, insets: Insets = NO_INSETS): Camera {
  const visible = Math.max(120, Math.min(viewport.width - insets.left - insets.right, viewport.height - insets.top - insets.bottom));
  const swarmZoom = Math.min(3.2, Math.max(1.9, (visible * 0.6) / (node.r * 2 + 60)));
  const wanted = node.kind === 'agent' ? 2.4 : node.kind === 'swarm' ? swarmZoom : 1.15;
  const zoom = clampZoom(Math.max(current.zoom, wanted));
  return {
    zoom,
    x: node.x - (insets.left - insets.right) / 2 / zoom,
    y: node.y - (insets.top - insets.bottom) / 2 / zoom,
  };
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export function easeOutBack(t: number): number {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

/**
 * The camera part way through a flight. Zoom moves in log space (it feels even), and long flights pull back a
 * little in the middle so the person sees where they are going.
 */
export function interpolateCamera(from: Camera, to: Camera, t: number, viewport: Viewport): Camera {
  const eased = easeInOutCubic(Math.min(1, Math.max(0, t)));
  const logZoom = Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * eased;
  const travel = Math.hypot(to.x - from.x, to.y - from.y) * Math.min(from.zoom, to.zoom);
  const pull = Math.min(0.35, travel / Math.max(1, Math.max(viewport.width, viewport.height)) * 0.3);
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
    zoom: clampZoom(Math.exp(logZoom) * (1 - pull * Math.sin(Math.PI * eased))),
  };
}

/** How long a flight takes: short hops are quick, long ones up to a second. */
export function flightDuration(from: Camera, to: Camera, viewport: Viewport): number {
  const travel = Math.hypot(to.x - from.x, to.y - from.y) * Math.min(from.zoom, to.zoom);
  const zoomChange = Math.abs(Math.log(to.zoom / from.zoom));
  const size = Math.max(1, Math.max(viewport.width, viewport.height));
  return Math.round(Math.min(1100, 380 + (travel / size) * 520 + zoomChange * 260));
}

/**
 * The node at a world point. Agents win over machines, machines over swarms (a swarm's circle surrounds its agents).
 * `zoom` keeps small things clickable: everything is at least `minScreenRadius` pixels wide.
 */
export function hitTest(layout: FleetLayout, point: Vec, zoom: number, minScreenRadius = 10): MapNode | null {
  const order: Array<MapNode['kind']> = ['agent', 'machine', 'swarm'];
  for (const kind of order) {
    let best: MapNode | null = null;
    let bestDistance = Infinity;
    for (const node of layout.nodes) {
      if (node.kind !== kind) continue;
      const reach = Math.max(node.r + (kind === 'agent' ? 3 : 0), minScreenRadius / zoom);
      const distance = Math.hypot(point.x - node.x, point.y - node.y);
      if (distance <= reach && distance < bestDistance) {
        best = node;
        bestDistance = distance;
      }
    }
    if (best) return best;
  }
  return null;
}

// ---------- Minimap ----------

export interface MinimapTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function minimapTransform(bounds: Bounds, size: Viewport, padding = 8): MinimapTransform {
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  const scale = Math.min((size.width - padding * 2) / width, (size.height - padding * 2) / height);
  return {
    scale,
    offsetX: (size.width - width * scale) / 2 - bounds.minX * scale,
    offsetY: (size.height - height * scale) / 2 - bounds.minY * scale,
  };
}

export function worldToMinimap(point: Vec, transform: MinimapTransform): Vec {
  return { x: point.x * transform.scale + transform.offsetX, y: point.y * transform.scale + transform.offsetY };
}

export function minimapToWorld(point: Vec, transform: MinimapTransform): Vec {
  return { x: (point.x - transform.offsetX) / transform.scale, y: (point.y - transform.offsetY) / transform.scale };
}

/** The part of the world the main view shows, as a rectangle on the minimap. */
export function viewportOnMinimap(camera: Camera, viewport: Viewport, transform: MinimapTransform): Bounds {
  const topLeft = worldToMinimap(screenToWorld({ x: 0, y: 0 }, camera, viewport), transform);
  const bottomRight = worldToMinimap(screenToWorld({ x: viewport.width, y: viewport.height }, camera, viewport), transform);
  return { minX: topLeft.x, minY: topLeft.y, maxX: bottomRight.x, maxY: bottomRight.y };
}

// ---------- Background ----------

export interface Star {
  /** 0…1 inside a repeating tile. */
  x: number;
  y: number;
  size: number;
  /** 0…1: how bright at rest. */
  brightness: number;
  phase: number;
  /** How much it moves with the camera (far stars move less). */
  depth: number;
}

/** A small deterministic random number generator (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The same sky every time: three depths of stars. */
export function starfield(count: number, seed = 1894): Star[] {
  const random = seededRandom(seed);
  return Array.from({ length: count }, () => {
    const layer = random();
    return {
      x: random(),
      y: random(),
      size: layer > 0.92 ? 1.6 + random() : layer > 0.6 ? 1 + random() * 0.5 : 0.55 + random() * 0.4,
      brightness: 0.25 + random() * 0.75,
      phase: random() * Math.PI * 2,
      depth: layer > 0.92 ? 0.3 : layer > 0.6 ? 0.16 : 0.06,
    };
  });
}

/** Which labels are readable at a zoom level. Machine names always are; the map drops the ones that would overlap. */
export function levelOfDetail(zoom: number): { machineLabels: boolean; swarmLabels: boolean; agentLabels: boolean } {
  return { machineLabels: true, swarmLabels: zoom >= 0.62, agentLabels: zoom >= 1.55 };
}

/** The ids of machines that were not on the map before, so the map can fly them in. */
export function arrivedMachines(previous: ReadonlySet<string> | null, layout: FleetLayout): string[] {
  if (!previous) return [];
  return layout.nodes.filter((node) => node.kind === 'machine' && node.ring >= 0 && !previous.has(node.id)).map((node) => node.id);
}

/** Machines in map order: this one, then ring by ring (desktop, Docker, Modal, RunPod, Fly), by name within a ring. */
export function machinesInOrder(thisMachine: FleetMachineView, machines: FleetMachineView[]): FleetMachineView[] {
  const others = machines.filter((machine) => machine.machineId !== thisMachine.machineId);
  return [thisMachine, ...MACHINE_GROUPS.flatMap((group) => others.filter((machine) => machineGroup(machine.kind) === group).sort(byName))];
}

/** What is selected on the map and in the list. */
export type FleetSelection =
  | { kind: 'machine'; machineId: string }
  | { kind: 'swarm'; machineId: string; swarmId: string }
  | { kind: 'agent'; machineId: string; swarmId: string; name: string };

export function selectionNodeId(selection: FleetSelection | null): string | null {
  if (!selection) return null;
  if (selection.kind === 'machine') return selection.machineId;
  if (selection.kind === 'swarm') return swarmNodeId(selection.machineId, selection.swarmId);
  return agentNodeId(selection.machineId, selection.swarmId, selection.name);
}

export function selectionOf(node: MapNode | null): FleetSelection | null {
  if (!node) return null;
  if (node.kind === 'machine') return { kind: 'machine', machineId: node.machineId };
  if (node.kind === 'swarm') return { kind: 'swarm', machineId: node.machineId, swarmId: node.swarmId };
  return { kind: 'agent', machineId: node.machineId, swarmId: node.swarmId, name: node.member.name };
}
