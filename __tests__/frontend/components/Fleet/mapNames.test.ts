/** The names on the map of the machines: whole, and never on top of each other, however many machines there are. */
import { layoutFleet } from '@/frontend/components/Fleet/layout';
import { hasRoomForAllNames, NAME_LINE, namesThatFit, radiusAt, type NameOnMap, type PlaceOnMap } from '@/frontend/components/Fleet/map/names';
import type { Shown } from '@/frontend/components/Fleet/page/machineWords';
import type { FleetMachineView } from '@/shared/types/fleet';
import { fleetFixture } from '../../../fixtures/fleet/fleetFixture';

function placesOf(count: number, nameOf: (index: number) => string, { open, shown = { text: 'Ready' } }: { open?: number; shown?: Shown } = {}): PlaceOnMap[] {
  const { overview } = fleetFixture();
  const [first] = overview.machines;
  const machines: FleetMachineView[] = Array.from({ length: count }, (_, index) => ({ ...first, machineId: `fm-${index}`, name: nameOf(index), swarms: [] }));
  const { nodes } = layoutFleet(overview.thisMachine, machines, overview.swarms);
  return nodes.flatMap((place): PlaceOnMap[] => {
    if (place.kind === 'agent') return [];
    const { id, x, y, r } = place;
    const shared = { id, x, y, r, shown, brief: 'Needs attention', opened: { kind: 'machine' as const, id }, href: '', isOpen: id === `fm-${open}` };
    return [place.kind === 'machine' ? { ...shared, machine: place.machine, isThis: place.machine.isThis, name: place.machine.name } : { ...shared, name: place.swarm.title }];
  });
}

const worker = (index: number) => `Fleet worker node ${String(index + 1).padStart(2, '0')}`;
const VIEW = { width: 1_100, height: 700 };
interface Box { left: number; right: number; top: number; bottom: number }
const touch = (a: Box, b: Box) => a.top < b.bottom && b.top < a.bottom && a.left < b.right && b.left < a.right;

function boxOf(place: PlaceOnMap, { side, width, lines }: NameOnMap, zoom: number): Box {
  const [x, y, r, height] = [place.x * zoom, place.y * zoom, radiusAt(place, zoom), lines * NAME_LINE];
  const left = { below: x - width / 2, above: x - width / 2, right: x + r, left: x - r - width }[side];
  const top = { below: y + r, above: y - r - height, right: y - height / 2, left: y - height / 2 }[side];
  return { left, right: left + width, top, bottom: top + height };
}

it.each([3, 12, 47, 200])('of %d machines never run into each other or over another machine, at any distance', (count) => {
  const places = placesOf(count, worker);
  for (const zoom of [0.1, 0.25, 0.35, 0.45, 0.6, 0.8, 1, 1.3, 2]) {
    const named = namesThatFit(places, zoom, VIEW);
    const names = places.flatMap((place) => (named.has(place.id) ? [{ place, box: boxOf(place, named.get(place.id)!, zoom) }] : []));
    const circles = places.map((place) => {
      const [x, y, r] = [place.x * zoom, place.y * zoom, radiusAt(place, zoom)];
      return { place, box: { left: x - r, right: x + r, top: y - r, bottom: y + r } };
    });
    names.forEach(({ place, box }, index) => {
      expect(names.slice(index + 1).filter((other) => touch(box, other.box))).toEqual([]);
      if (!place.isThis) expect(circles.filter((circle) => circle.place !== place && touch(box, circle.box))).toEqual([]);
    });
  }
});

it('are there for every machine as soon as there is room', () => {
  const places = placesOf(47, worker);
  const named = namesThatFit(places, 1, VIEW);
  expect(places.filter(({ id, machine }) => machine && !named.has(id))).toEqual([]);
});

it('stand in full, over two lines where one is too long', () => {
  const places = placesOf(7, () => 'Büro-Rechner von Annegret Schwarzenbacher');
  const named = namesThatFit(places, 1, VIEW);
  const wide = places.filter(({ machine }) => machine && !machine.isThis).map(({ id }) => named.get(id)!);
  expect(wide).toHaveLength(7);
  wide.forEach(({ lines, width }) => {
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(width).toBeGreaterThan(170);
  });
});

it('stay in the view while it shows the whole map', () => {
  const places = placesOf(47, worker);
  const [left, right] = [Math.min(...places.map(({ x, r }) => x - r)), Math.max(...places.map(({ x, r }) => x + r))];
  const view = { width: 356, height: 600 };
  const zoom = (view.width - 112) / (right - left);
  const named = namesThatFit(places, zoom, view);
  places.filter(({ id, isThis }) => !isThis && named.has(id)).forEach((place) => {
    const box = boxOf(place, named.get(place.id)!, zoom);
    expect(box.left).toBeGreaterThan(((left + right) * zoom - view.width) / 2);
    expect(box.right).toBeLessThan(((left + right) * zoom + view.width) / 2);
  });
});

it('say in few words what a longer message is about', () => {
  const shown: Shown = { state: 'failed', text: 'RunPod GPU can’t start: the RunPod balance is too low to keep this machine running' };
  const places = placesOf(3, worker, { shown });
  expect(new Set([...namesThatFit(places, 1, VIEW).values()].map(({ says }) => says))).toEqual(new Set(['Needs attention']));
});

it('are there for this computer and the open machine also far away', () => {
  const places = placesOf(200, worker, { open: 150 });
  const named = namesThatFit(places, 0.15, VIEW);
  expect([...named.keys()].slice(0, 2)).toEqual(['fm-150', places.find(({ isThis }) => isThis)!.id]);
  expect(named.get('fm-150')).toMatchObject({ nameLines: 1 });
  expect(named.get('fm-150')).not.toHaveProperty('isCut');
});

it('get shorter where there is no room for the whole name, before they go', () => {
  const places = placesOf(40, worker);
  const named = namesThatFit(places, 0.45, VIEW);
  const machines = places.filter(({ machine }) => machine);
  expect(machines.filter(({ id }) => named.get(id)?.isCut).length).toBeGreaterThan(0);
  expect(machines.filter(({ id }) => named.has(id)).length).toBeGreaterThan(machines.length * 0.9);
});

it('all have room on a phone for a few machines, and not for many', () => {
  const phone = { width: 356, height: 600 };
  expect(hasRoomForAllNames(placesOf(1, () => 'Laptop').filter(({ machine }) => machine), phone)).toBe(true);
  expect(hasRoomForAllNames(placesOf(40, worker), phone)).toBe(false);
});

it('are there far away for the machine that needs a look, also between many others', () => {
  const crowd = placesOf(47, worker);
  crowd.filter(({ machine, isThis }) => machine && !isThis).forEach(({ id }) => {
    const places = crowd.map((place) => (place.id === id ? { ...place, shown: { state: 'failed' as const, text: 'Needs attention' } } : place));
    const named = namesThatFit(places, 0.3, { width: 356, height: 600 });
    expect(named.get(id)).toMatchObject({ nameLines: expect.any(Number) });
    expect(named.get(id)).not.toHaveProperty('isCut');
  });
});

it('are there for teams too as soon as they are more than dots', () => {
  const places = placesOf(3, worker);
  const named = namesThatFit(places, 0.5, { width: 356, height: 600 });
  expect(places.filter(({ machine }) => !machine).some(({ id }) => named.has(id))).toBe(true);
});
