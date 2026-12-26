import { layoutFleet, swarmNodeId, type FleetLayout, type MapMachineNode } from '@/frontend/components/Fleet/layout';
import { IDS, fleetFixture } from '../../fixtures/fleet/fleetFixture';

const { overview } = fleetFixture(Date.parse('2026-12-20T10:00:00Z'));
const { thisMachine, machines, swarms } = overview;
const layout = layoutFleet(thisMachine, machines, swarms);

const machineNodes = ({ nodes }: FleetLayout) => nodes.filter((node): node is MapMachineNode => node.kind === 'machine');
const around = (all: FleetLayout) => machineNodes(all).filter(({ id }) => id !== all.centerId);
const farOut = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y);
const fromStraightBelow = ({ x, y }: { x: number; y: number }) => Math.abs(Math.atan2(x, y));
const onRing = (all: FleetLayout, radius: number) => around(all).filter((node) => Math.abs(farOut(node) - radius) < 0.01);

describe('where everything stands on the map', () => {
  it('puts this computer in the middle and every other machine on a ring around it', () => {
    expect(layout.byId.get(thisMachine.machineId)).toMatchObject({ kind: 'machine', x: 0, y: 0 });
    expect(layout.rings.flatMap((radius) => onRing(layout, radius))).toHaveLength(machines.length);
  });

  it('starts a ring only when the one inside is full, and keeps them apart', () => {
    expect(layoutFleet(thisMachine, machines.slice(0, 3), []).rings).toHaveLength(1);
    const { rings } = layoutFleet(thisMachine, Array.from({ length: 200 }, (_, index) => ({ ...machines[0], machineId: `m-${index}` })), []);
    expect(rings.length).toBeGreaterThan(2);
    for (const [index, radius] of rings.entries()) expect(radius - (rings[index - 1] ?? 0)).toBeGreaterThanOrEqual(96);
  });

  it('lets no two of 200 machines overlap', () => {
    const nodes = machineNodes(layoutFleet(thisMachine, Array.from({ length: 200 }, (_, index) => ({ ...machines[0], machineId: `m-${index}`, swarms: [] })), []));
    const tooClose = nodes.flatMap((a, index) => nodes.slice(index + 1).filter((b) => Math.hypot(a.x - b.x, a.y - b.y) <= a.r + b.r));
    expect(tooClose).toEqual([]);
  });

  it('draws each team with every member around the one who leads, linked to its machine', () => {
    for (const { machineId, swarmId, members } of swarms) {
      const id = swarmNodeId(machineId, swarmId);
      const team = layout.byId.get(id)!;
      const agents = layout.nodes.filter((node) => node.kind === 'agent' && node.swarmId === swarmId);
      for (const agent of agents) expect(Math.hypot(agent.x - team.x, agent.y - team.y)).toBeLessThan(team.r);
      expect(agents).toHaveLength(members.length);
      expect(agents.filter((agent) => agent.kind === 'agent' && agent.lead)).toHaveLength(1);
      expect(layout.links).toContainEqual(expect.objectContaining({ kind: 'swarm', fromId: machineId, toId: id }));
    }
    expect(layout.nodes.find((node) => node.kind === 'agent' && node.member.name === 'Operator')).toMatchObject({ lead: true });
  });

  it('links every machine to this one with the way it is reached', () => {
    for (const { machineId, route } of machines) {
      expect(layout.links).toContainEqual(expect.objectContaining({ id: `link:${machineId}`, kind: 'machine', fromId: IDS.studio, toId: machineId, route }));
    }
  });

  it('puts no machine straight below this one, where its name is', () => {
    for (let count = 1; count <= 7; count += 1) {
      const all = layoutFleet(thisMachine, Array.from({ length: count }, (_, index) => ({ ...machines[0], machineId: `m-${index}`, swarms: [] })), []);
      for (const node of around(all)) expect(fromStraightBelow(node)).toBeGreaterThan(0.399);
    }
    for (const node of around(layout)) expect(fromStraightBelow(node)).toBeGreaterThan(0.399);
  });

  it('hangs a team past the name of its machine', () => {
    const laptop = layout.byId.get(IDS.laptop)!;
    const docs = layout.byId.get(swarmNodeId(IDS.laptop, 'team-docs'))!;
    const apart = Math.hypot(docs.x - laptop.x, docs.y - laptop.y);
    const downward = Math.max(0, (docs.y - laptop.y) / apart);
    expect(apart - laptop.r - docs.r).toBeGreaterThanOrEqual(20 + 46 * downward - 0.001);
  });

  it('lays out the same machines the same way, whatever order they come in', () => {
    const places = ({ nodes }: FleetLayout) => nodes.map(({ id, x, y }) => [id, Math.round(x), Math.round(y)]);
    expect(places(layoutFleet(thisMachine, machines.toReversed(), swarms))).toEqual(places(layout));
  });

  it('shows only this computer when nothing is linked', () => {
    expect(layoutFleet(thisMachine, [], [])).toMatchObject({ nodes: [{ id: IDS.studio }], rings: [], links: [] });
  });

  it.each([2, 3, 6, 12])('covers none of the %i teams of a machine with another', (count) => {
    const teams = Array.from({ length: count }, (_, index) => ({ ...swarms[2], swarmId: `team-${index}` }));
    const laptop = machines.find(({ machineId }) => machineId === IDS.laptop)!;
    const { nodes } = layoutFleet(thisMachine, [{ ...laptop, swarms: teams }], teams);
    const placed = nodes.flatMap((node) => (node.kind === 'swarm' ? [node] : []));
    expect(placed).toHaveLength(count);
    for (const [index, one] of placed.entries()) {
      for (const other of placed.slice(index + 1)) expect(Math.hypot(one.x - other.x, one.y - other.y)).toBeGreaterThanOrEqual(one.r + other.r);
    }
  });

  it('lists a team once that the machine and the overview both tell about', () => {
    const laptop = machines.find(({ machineId }) => machineId === IDS.laptop)!;
    const { nodes } = layoutFleet(thisMachine, [{ ...laptop, swarms: [swarms[2]] }], swarms);
    expect(nodes.flatMap((node) => (node.kind === 'swarm' && node.machineId === IDS.laptop ? [node.swarmId] : []))).toEqual(['team-docs']);
  });
});
