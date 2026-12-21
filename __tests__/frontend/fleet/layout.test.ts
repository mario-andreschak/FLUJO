import {
  MAX_ZOOM,
  MIN_ZOOM,
  angleBetween,
  arrivedMachines,
  constellationRadius,
  fitCamera,
  flightDuration,
  focusCamera,
  hitTest,
  interpolateCamera,
  layoutFleet,
  levelOfDetail,
  machineBounds,
  machineGroup,
  machinesInOrder,
  minimapToWorld,
  minimapTransform,
  panBy,
  pointOnCurve,
  ringLabelAngle,
  ringPhase,
  screenToWorld,
  selectionNodeId,
  selectionOf,
  starfield,
  swarmNodeId,
  swarmsOf,
  viewportOnMinimap,
  worldToMinimap,
  worldToScreen,
  zoomAround,
  type FleetLayout,
  type MapMachineNode,
  type MapNode,
} from '@/frontend/components/Fleet/layout';
import { IDS, fleetFixture } from '../../fixtures/fleet/fleetFixture';

const VIEWPORT = { width: 1200, height: 800 };
const fixture = fleetFixture(Date.parse('2026-12-20T10:00:00Z'));
const { overview } = fixture;

function machineNodes(layout: FleetLayout): MapMachineNode[] {
  return layout.nodes.filter((node): node is MapMachineNode => node.kind === 'machine');
}

function inside(bounds: FleetLayout['bounds'], node: MapNode): boolean {
  return node.x - node.r >= bounds.minX && node.x + node.r <= bounds.maxX && node.y - node.r >= bounds.minY && node.y + node.r <= bounds.maxY;
}

describe('Fleet map layout', () => {
  const layout = layoutFleet(overview.thisMachine, overview.machines, overview.swarms);

  it('puts this machine in the middle and every other machine on a ring for where it runs', () => {
    const center = layout.byId.get(overview.thisMachine.machineId);
    expect(center).toMatchObject({ kind: 'machine', x: 0, y: 0, ring: -1 });
    expect(layout.rings.map((ring) => ring.group)).toEqual(['desktop', 'docker', 'modal', 'runpod', 'fly']);
    expect(layout.rings.map((ring) => ring.count)).toEqual([2, 1, 1, 1, 2]);
    for (const node of machineNodes(layout).filter((entry) => entry.ring >= 0)) {
      const ring = layout.rings[node.ring];
      expect(ring.group).toBe(machineGroup(node.machine.kind));
      expect(Math.hypot(node.x, node.y)).toBeCloseTo(ring.radius, 5);
    }
  });

  it('keeps rings apart and grows them outward', () => {
    const radii = layout.rings.map((ring) => ring.radius);
    for (let index = 1; index < radii.length; index += 1) expect(radii[index] - radii[index - 1]).toBeGreaterThanOrEqual(96);
  });

  it('never lets two machines overlap, even with many on one ring', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ ...overview.machines[0], machineId: `m-${index}`, name: `Laptop ${index}`, swarms: [] }));
    const crowded = layoutFleet(overview.thisMachine, many, []);
    const nodes = machineNodes(crowded);
    for (let a = 0; a < nodes.length; a += 1) {
      for (let b = a + 1; b < nodes.length; b += 1) {
        expect(Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y)).toBeGreaterThan(nodes[a].r + nodes[b].r);
      }
    }
  });

  it('draws each swarm as a constellation with every member as an agent, linked to its machine', () => {
    for (const swarm of overview.swarms) {
      const node = layout.byId.get(swarmNodeId(swarm.machineId, swarm.swarmId));
      expect(node).toMatchObject({ kind: 'swarm', r: constellationRadius(swarm.members.length) });
      const agents = layout.nodes.filter((entry) => entry.kind === 'agent' && entry.swarmId === swarm.swarmId);
      expect(agents).toHaveLength(swarm.members.length);
      expect(agents.filter((agent) => agent.kind === 'agent' && agent.lead)).toHaveLength(1);
      expect(layout.links.some((link) => link.kind === 'swarm' && link.toId === node?.id && link.fromId === swarm.machineId)).toBe(true);
    }
    const operator = layout.nodes.find((entry) => entry.kind === 'agent' && entry.member.name === 'Operator');
    expect(operator).toMatchObject({ lead: true });
  });

  it('links every machine to this one with the route it uses', () => {
    for (const machine of overview.machines) {
      const link = layout.links.find((entry) => entry.id === `link:${machine.machineId}`);
      expect(link).toMatchObject({ kind: 'machine', fromId: IDS.studio, toId: machine.machineId, route: machine.route });
      expect(pointOnCurve(link!, 0)).toEqual({ x: link!.from.x, y: link!.from.y });
      expect(pointOnCurve(link!, 1)).toEqual({ x: link!.to.x, y: link!.to.y });
    }
  });

  it('never puts a machine straight below this one, where its name is', () => {
    for (const node of machineNodes(layout).filter((entry) => entry.ring >= 0)) {
      expect(angleBetween(node.angle, Math.PI / 2)).toBeGreaterThanOrEqual(0.4);
    }
    for (let ring = 0; ring < 6; ring += 1) {
      for (let count = 1; count <= 7; count += 1) {
        const phase = ringPhase(ring, count);
        for (let index = 0; index < count; index += 1) {
          expect(angleBetween(phase + (index / count) * Math.PI * 2, Math.PI / 2)).toBeGreaterThanOrEqual(0.4);
        }
      }
    }
  });

  it('turns each ring so its machines don\'t sit right behind the ones inside', () => {
    const rings = layout.rings.map((ring) => machineNodes(layout).filter((node) => node.ring === ring.index).map((node) => node.angle));
    for (let index = 1; index < rings.length; index += 1) {
      for (const angle of rings[index]) {
        for (const inside of rings[index - 1]) expect(angleBetween(angle, inside)).toBeGreaterThanOrEqual(0.3 - 1e-9);
      }
    }
  });

  it('puts each ring\'s name where none of its machines are', () => {
    for (const ring of layout.rings) {
      const angles = machineNodes(layout).filter((node) => node.ring === ring.index).map((node) => node.angle);
      for (const angle of angles) expect(angleBetween(ring.labelAngle, angle)).toBeGreaterThan(0.5);
    }
    expect(angleBetween(ringLabelAngle([-Math.PI / 2]), -Math.PI / 2)).toBeGreaterThan(1);
    expect(angleBetween(ringLabelAngle([]), -Math.PI / 2 - 0.6)).toBeLessThan(0.1);
    expect(angleBetween(0.1, Math.PI * 2 - 0.1)).toBeCloseTo(0.2, 6);
  });

  it('hangs a swarm below its machine past the machine\'s name', () => {
    const laptop = layout.byId.get(IDS.laptop);
    const docs = layout.byId.get(swarmNodeId(IDS.laptop, 'team-docs'));
    expect(laptop && docs).toBeTruthy();
    if (laptop?.kind !== 'machine' || docs?.kind !== 'swarm') return;
    const gap = Math.hypot(docs.x - laptop.x, docs.y - laptop.y) - laptop.r - docs.r;
    const downward = Math.max(0, (docs.y - laptop.y) / Math.hypot(docs.x - laptop.x, docs.y - laptop.y));
    expect(gap).toBeGreaterThanOrEqual(20 + 46 * downward - 0.001);
  });

  it('contains every node in its bounds', () => {
    for (const node of layout.nodes) expect(inside(layout.bounds, node)).toBe(true);
  });

  it('lays out the same fleet the same way every time', () => {
    const again = layoutFleet(overview.thisMachine, [...overview.machines].reverse(), overview.swarms);
    expect(again.nodes.map((node) => [node.id, Math.round(node.x), Math.round(node.y)])).toEqual(layout.nodes.map((node) => [node.id, Math.round(node.x), Math.round(node.y)]));
  });

  it('shows only this machine when nothing is linked', () => {
    const empty = layoutFleet(overview.thisMachine, [], []);
    expect(empty.nodes).toHaveLength(1);
    expect(empty.rings).toEqual([]);
    expect(empty.links).toEqual([]);
  });

  it('lists swarms from the machine and the overview once each', () => {
    const laptop = overview.machines.find((machine) => machine.machineId === IDS.laptop)!;
    const withOwn = { ...laptop, swarms: [overview.swarms[2]] };
    expect(swarmsOf(withOwn, overview.swarms).map((swarm) => swarm.swarmId)).toEqual(['team-docs']);
  });
});

describe('Fleet map camera', () => {
  const layout = layoutFleet(overview.thisMachine, overview.machines, overview.swarms);

  it('converts between world and screen both ways', () => {
    const camera = { x: 120, y: -40, zoom: 1.7 };
    const point = { x: 33, y: 210 };
    const back = screenToWorld(worldToScreen(point, camera, VIEWPORT), camera, VIEWPORT);
    expect(back.x).toBeCloseTo(point.x, 6);
    expect(back.y).toBeCloseTo(point.y, 6);
  });

  it('zooms around the pointer, keeping the thing under it in place, within limits', () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    const pointer = { x: 900, y: 200 };
    const before = screenToWorld(pointer, camera, VIEWPORT);
    const zoomed = zoomAround(camera, 1.6, pointer, VIEWPORT);
    const after = screenToWorld(pointer, zoomed, VIEWPORT);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(zoomAround(camera, 1000, pointer, VIEWPORT).zoom).toBe(MAX_ZOOM);
    expect(zoomAround(camera, 0.0001, pointer, VIEWPORT).zoom).toBe(MIN_ZOOM);
  });

  it('pans with the drag', () => {
    expect(panBy({ x: 10, y: 10, zoom: 2 }, 40, -20)).toEqual({ x: -10, y: 20, zoom: 2 });
  });

  it('fits the whole fleet inside the part of the map not covered by a panel', () => {
    const insets = { top: 0, left: 0, bottom: 0, right: 420 };
    const camera = fitCamera(layout.bounds, VIEWPORT, { insets, padding: 36 });
    const topLeft = worldToScreen({ x: layout.bounds.minX, y: layout.bounds.minY }, camera, VIEWPORT);
    const bottomRight = worldToScreen({ x: layout.bounds.maxX, y: layout.bounds.maxY }, camera, VIEWPORT);
    expect(topLeft.x).toBeGreaterThanOrEqual(35.9);
    expect(topLeft.y).toBeGreaterThanOrEqual(35.9);
    expect(bottomRight.x).toBeLessThanOrEqual(VIEWPORT.width - 420 - 35.9);
    expect(bottomRight.y).toBeLessThanOrEqual(VIEWPORT.height - 35.9);
  });

  it('focuses a node in the visible part, close enough to read', () => {
    const swarm = layout.byId.get(swarmNodeId(IDS.home, 'fleet-nightly'))!;
    const insets = { top: 0, left: 0, bottom: 0, right: 400 };
    const camera = focusCamera(swarm, VIEWPORT, { x: 0, y: 0, zoom: 0.5 }, insets);
    expect(camera.zoom).toBeGreaterThanOrEqual(1.9);
    expect(camera.zoom).toBeLessThanOrEqual(3.2);
    expect(swarm.r * 2 * camera.zoom).toBeLessThanOrEqual(Math.min(VIEWPORT.width - 400, VIEWPORT.height) * 0.6);
    const onScreen = worldToScreen(swarm, camera, VIEWPORT);
    expect(onScreen.x).toBeCloseTo((VIEWPORT.width - 400) / 2, 5);
    expect(onScreen.y).toBeCloseTo(VIEWPORT.height / 2, 5);
  });

  it('flies smoothly from start to end in a bounded time', () => {
    const from = { x: 0, y: 0, zoom: 0.4 };
    const to = { x: 900, y: -300, zoom: 2 };
    expect(interpolateCamera(from, to, 0, VIEWPORT)).toEqual(from);
    const end = interpolateCamera(from, to, 1, VIEWPORT);
    expect(end.x).toBeCloseTo(to.x, 6);
    expect(end.zoom).toBeCloseTo(to.zoom, 6);
    const middle = interpolateCamera(from, to, 0.5, VIEWPORT);
    expect(middle.x).toBeGreaterThan(0);
    expect(middle.x).toBeLessThan(900);
    expect(flightDuration(from, to, VIEWPORT)).toBeLessThanOrEqual(1100);
    expect(flightDuration(from, from, VIEWPORT)).toBeGreaterThan(0);
  });

  it('finds what was clicked: agents before machines before swarms, small things still clickable', () => {
    const lead = layout.nodes.find((node) => node.kind === 'agent' && node.member.name === 'Ada')!;
    expect(hitTest(layout, { x: lead.x + 1, y: lead.y }, 1)?.id).toBe(lead.id);
    const swarm = layout.byId.get(swarmNodeId(IDS.studio, 'team-relaunch'))!;
    const between = layout.nodes.filter((node) => node.kind === 'agent' && node.swarmId === 'team-relaunch');
    const gap = { x: swarm.x + swarm.r - 2, y: swarm.y };
    const hit = hitTest(layout, gap, 1);
    expect(hit && (hit.id === swarm.id || between.some((agent) => agent.id === hit.id))).toBe(true);
    const laptop = layout.byId.get(IDS.laptop)!;
    const nearLaptop = { x: laptop.x + 10 / 0.2 - 1, y: laptop.y };
    expect(nearLaptop.x - laptop.x).toBeGreaterThan(laptop.r);
    expect(hitTest(layout, nearLaptop, 0.2)?.id).toBe(IDS.laptop);
    expect(hitTest(layout, { x: 99_999, y: 99_999 }, 1)).toBeNull();
  });

  it('frames one machine with its swarms for flying into it', () => {
    const bounds = machineBounds(layout, IDS.home)!;
    const swarm = layout.byId.get(swarmNodeId(IDS.home, 'fleet-nightly'))!;
    expect(bounds.minX).toBeLessThanOrEqual(swarm.x - swarm.r);
    expect(bounds.maxX).toBeGreaterThanOrEqual(swarm.x + swarm.r);
    expect(machineBounds(layout, 'nope')).toBeNull();
  });

  it('maps the minimap and the world onto each other and shows the visible part', () => {
    const transform = minimapTransform(layout.bounds, { width: 168, height: 112 });
    const point = { x: 140, y: -60 };
    const back = minimapToWorld(worldToMinimap(point, transform), transform);
    expect(back.x).toBeCloseTo(point.x, 6);
    expect(back.y).toBeCloseTo(point.y, 6);
    const corner = worldToMinimap({ x: layout.bounds.minX, y: layout.bounds.minY }, transform);
    expect(corner.x).toBeGreaterThanOrEqual(7.9);
    expect(corner.y).toBeGreaterThanOrEqual(7.9);
    const view = viewportOnMinimap({ x: 0, y: 0, zoom: 1 }, VIEWPORT, transform);
    expect(view.maxX - view.minX).toBeCloseTo(VIEWPORT.width * transform.scale, 6);
  });
});

describe('Fleet map helpers', () => {
  it('draws the same sky every time', () => {
    expect(starfield(30)).toEqual(starfield(30));
    expect(starfield(30, 7)).not.toEqual(starfield(30));
    for (const star of starfield(200)) {
      expect(star.x).toBeGreaterThanOrEqual(0);
      expect(star.x).toBeLessThan(1);
      expect(star.brightness).toBeLessThanOrEqual(1);
    }
  });

  it('shows more labels the closer you zoom', () => {
    expect(levelOfDetail(MIN_ZOOM)).toEqual({ machineLabels: true, swarmLabels: false, agentLabels: false });
    expect(levelOfDetail(1)).toEqual({ machineLabels: true, swarmLabels: true, agentLabels: false });
    expect(levelOfDetail(2)).toEqual({ machineLabels: true, swarmLabels: true, agentLabels: true });
  });

  it('knows which machines just arrived', () => {
    const before = layoutFleet(overview.thisMachine, overview.machines.slice(0, 3), []);
    const after = layoutFleet(overview.thisMachine, overview.machines, []);
    const known = new Set(before.nodes.map((node) => node.id));
    expect(arrivedMachines(known, after).sort()).toEqual(overview.machines.slice(3).map((machine) => machine.machineId).sort());
    expect(arrivedMachines(null, after)).toEqual([]);
  });

  it('orders machines like the map: this one, then ring by ring, by name', () => {
    expect(machinesInOrder(overview.thisMachine, overview.machines).map((machine) => machine.name)).toEqual([
      'Studio PC', 'Home server', 'Travel laptop', 'Docker sandbox', 'Modal worker', 'RunPod GPU', 'Fly backup', 'Fly edge',
    ]);
  });

  it('turns a selection into a node id and back', () => {
    const layout = layoutFleet(overview.thisMachine, overview.machines, overview.swarms);
    const selections = [
      { kind: 'machine', machineId: IDS.laptop },
      { kind: 'swarm', machineId: IDS.home, swarmId: 'fleet-nightly' },
      { kind: 'agent', machineId: IDS.laptop, swarmId: 'team-docs', name: 'Lingua' },
    ] as const;
    for (const selection of selections) {
      const id = selectionNodeId(selection);
      expect(selectionOf(layout.byId.get(id!) ?? null)).toEqual(selection);
    }
    expect(selectionNodeId(null)).toBeNull();
    expect(selectionOf(null)).toBeNull();
  });
});
