/** The names on the map of the machines: they never run into each other, however many machines there are. */
import { layoutFleet } from '@/frontend/components/Fleet/layout';
import { namesThatFit, type PlaceNode } from '@/frontend/components/Fleet/map/names';
import type { FleetMachineView } from '@/shared/types/fleet';
import { fleetFixture } from '../../../fixtures/fleet/fleetFixture';

function placesOf(count: number, nameOf: (index: number) => string, open?: number): PlaceNode[] {
  const { overview } = fleetFixture();
  const [first] = overview.machines;
  const machines: FleetMachineView[] = Array.from({ length: count }, (_, index) => ({ ...first, machineId: `fm-${index}`, name: nameOf(index), swarms: [] }));
  const { nodes } = layoutFleet(overview.thisMachine, machines, overview.swarms);
  return nodes.flatMap((place): PlaceNode[] => {
    const base = { id: place.id, position: { x: place.x, y: place.y }, width: place.r * 2, height: place.r * 2 };
    const shared = { href: '', shown: { text: 'Ready' }, isOpen: place.id === `fm-${open}`, onOpen: () => {} };
    if (place.kind === 'machine') return [{ ...base, type: 'machine', data: { ...shared, place, isThis: place.machine.isThis, name: place.machine.name, nameRoom: place.nameRoom } }];
    return place.kind === 'swarm' ? [{ ...base, type: 'team', data: { ...shared, place, members: [], name: place.swarm.title, nameRoom: place.r * 2 + 40 } }] : [];
  });
}

const worker = (index: number) => `Fleet worker node ${String(index + 1).padStart(2, '0')}`;
type Box = { x: number; half: number; top: number; bottom: number };
const touch = (a: Box, b: Box) => a.top < b.bottom && b.top < a.bottom && Math.abs(a.x - b.x) < a.half + b.half;

it.each([3, 12, 47, 200])('of %d machines never run into each other or over another machine, at any distance', (count) => {
  const places = placesOf(count, worker);
  for (const zoom of [0.1, 0.25, 0.35, 0.45, 0.6, 0.8, 1, 1.3, 2]) {
    const names = [...namesThatFit(places, zoom).values()];
    const circles = places.map(({ position, width = 0 }) => ({ x: position.x * zoom, half: (width / 2) * zoom, top: position.y * zoom - (width / 2) * zoom, bottom: position.y * zoom + (width / 2) * zoom }));
    const middle = names[0];
    names.forEach((name, index) => {
      expect(names.slice(index + 1).filter((other) => touch(name, other))).toEqual([]);
      if (name !== middle) expect(circles.filter((circle) => touch(name, circle))).toEqual([]);
    });
  }
});

it('are there for every machine as soon as there is room', () => {
  const places = placesOf(47, worker);
  const named = namesThatFit(places, 1);
  expect(places.filter(({ id, type }) => type === 'machine' && !named.has(id))).toEqual([]);
  expect(namesThatFit(places, 0.1).size).toBeLessThan(3);
});

it('take the room that nobody else needs', () => {
  const places = placesOf(47, worker);
  const zoom = 0.45;
  const named = namesThatFit(places, zoom);
  expect(places.filter(({ id, data }) => (named.get(id)?.half ?? 0) * 2 > data.nameRoom * zoom + 1).length).toBeGreaterThan(5);
});

it('are there for the open machine also far away', () => {
  expect([...namesThatFit(placesOf(200, worker, 150), 0.15).keys()]).toEqual(['fm-150']);
});
