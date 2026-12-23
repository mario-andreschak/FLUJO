jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/store', () => {
  const actual = jest.requireActual('@/backend/services/fleet/store');
  return { ...actual, writeFleetFile: jest.fn(actual.writeFleetFile) };
});

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  flushFleetEvents, recentFleetEvents, recordFleetEvent, startFleetEvents, stopFleetEvents,
} from '@/backend/services/fleet/events';
import { fleetSavesSettled, writeFleetFile } from '@/backend/services/fleet/store';
import { makeMachine, removeMachines, type TestMachine } from './fleetMachines';

const FILE = 'events.json';
let machine: TestMachine;

const eventWrites = () => jest.mocked(writeFleetFile).mock.calls.filter(([name]) => name === FILE);

beforeEach(async () => {
  machine = await makeMachine('events');
  jest.mocked(writeFleetFile).mockClear();
});

afterEach(async () => {
  jest.useRealTimers();
  await machine.run(() => stopFleetEvents());
  delete (globalThis as { __flujoFleetEvents?: unknown }).__flujoFleetEvents;
  await fleetSavesSettled();
  await removeMachines();
});

it('keeps activity across a restart with the same ids and leaves creation progress in memory only', async () => {
  await machine.run(() => startFleetEvents());
  const kept = machine.run(() => recordFleetEvent({ kind: 'machine.linked', machineId: 'machine-a', text: 'Machine A was linked.' }));
  machine.run(() => recordFleetEvent({ kind: 'machine.step', creationId: 'creation-a', step: 'prepare', text: 'Starting Machine A.' }));
  await machine.run(() => flushFleetEvents());

  delete (globalThis as { __flujoFleetEvents?: unknown }).__flujoFleetEvents;
  const duringStart = machine.run(() => recordFleetEvent({ kind: 'machine.named', machineId: 'machine-a', text: 'Machine A was named.' }));
  await machine.run(() => startFleetEvents());

  expect(machine.run(() => recentFleetEvents(500)).map(event => event.id)).toEqual([kept.id, duringStart.id]);
  expect(machine.run(() => recentFleetEvents(500)).some(event => event.kind === 'machine.step')).toBe(false);
});

it('writes a burst once after two seconds instead of once per event', async () => {
  jest.useFakeTimers();
  await machine.run(() => startFleetEvents());
  jest.mocked(writeFleetFile).mockClear();

  machine.run(() => {
    for (let index = 0; index < 1_000; index += 1) {
      recordFleetEvent({ kind: 'machine.state', machineId: 'machine-a', text: `State ${index}` });
    }
  });

  expect(eventWrites()).toHaveLength(0);
  await jest.advanceTimersByTimeAsync(1_999);
  expect(eventWrites()).toHaveLength(0);
  await jest.advanceTimersByTimeAsync(1);
  await fleetSavesSettled();
  expect(eventWrites()).toHaveLength(1);
  expect(machine.run(() => recentFleetEvents(500))).toHaveLength(500);
});

it('starts with an empty list when both saved copies are broken and repairs them on the next event', async () => {
  const dir = path.join(machine.dir, 'fleet');
  await fs.mkdir(dir, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(dir, FILE), '{broken', 'utf8'),
    fs.writeFile(path.join(dir, `${FILE}.bak`), '{also broken', 'utf8'),
  ]);

  await expect(machine.run(() => startFleetEvents())).resolves.toBeUndefined();
  expect(machine.run(() => recentFleetEvents(500))).toEqual([]);

  machine.run(() => recordFleetEvent({ kind: 'machine.linked', machineId: 'machine-a', text: 'Machine A was linked.' }));
  await machine.run(() => stopFleetEvents());
  const repaired = JSON.parse(await fs.readFile(path.join(dir, FILE), 'utf8')) as { events: unknown[] };
  expect(repaired.events).toHaveLength(1);
});
