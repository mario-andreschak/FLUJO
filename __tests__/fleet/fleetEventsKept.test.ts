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
  fleetActivity, flushFleetEvents, recentFleetEvents, recordFleetEvent, startFleetEvents,
} from '@/backend/services/fleet/events';
import { fleetSavesSettled, writeFleetFile } from '@/backend/services/fleet/store';
import type { FleetEvent } from '@/shared/types/fleet';
import { makeMachine, removeMachines, type TestMachine } from './fleetMachines';

let machine: TestMachine;

const file = () => path.join(machine.dir, 'fleet', 'events.json');
const start = () => machine.run(() => startFleetEvents());
const flush = () => machine.run(() => flushFleetEvents());
const record = (kind: FleetEvent['kind'], text: string) => machine.run(() => recordFleetEvent({ kind, machineId: 'machine-a', text }));
const pass = (ms: number) => machine.run(() => jest.advanceTimersByTimeAsync(ms));
const shownIds = () => fleetActivity().map(event => event.id);
const savedIds = async () => JSON.parse(await fs.readFile(file(), 'utf8')).events.map((event: FleetEvent) => event.id);

const forget = () => { delete (globalThis as { __flujoFleetEvents?: unknown }).__flujoFleetEvents; };

async function restart(): Promise<void> {
  await flush();
  forget();
  await start();
}

async function writeSaved(text: string): Promise<void> {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await Promise.all([fs.writeFile(file(), text, 'utf8'), fs.writeFile(`${file()}.bak`, text, 'utf8')]);
}

const earlier = { id: 'earlier', at: '2026-12-23T12:00:00.000Z', kind: 'machine.linked', machineId: 'machine-a', text: 'Machine A was linked.' };

beforeEach(async () => {
  machine = await makeMachine('events');
  jest.mocked(writeFleetFile).mockClear();
});

afterEach(async () => {
  jest.useRealTimers();
  await flush();
  forget();
  await fleetSavesSettled();
  await removeMachines();
});

it('keeps activity across a restart with the same ids, together with what happened before it was read', async () => {
  await start();
  const kept = record('machine.linked', 'Machine A was linked.');
  await flush();
  forget();
  const duringStart = record('machine.named', 'Machine A was named.');
  await start();

  expect(shownIds()).toEqual([kept.id, duringStart.id]);
  expect(recentFleetEvents(500).map(event => event.id)).toEqual([kept.id, duringStart.id]);
  await flush();
  expect(await savedIds()).toEqual([kept.id, duringStart.id]);
});

it.each(['rpc', 'machine.step'] as const)('never lets %s events push out a line that stays, or saves them', async kind => {
  await start();
  const before = record('machine.linked', 'Machine A was linked.');
  await flush();
  jest.mocked(writeFleetFile).mockClear();
  for (let index = 0; index < 501; index += 1) record(kind, `Moment ${index}`);
  await flush();
  expect(writeFleetFile).not.toHaveBeenCalled();
  expect(shownIds()).toContain(before.id);

  const after = record('machine.named', 'Machine A was named.');
  await restart();
  expect(shownIds()).toEqual([before.id, after.id]);
});

it('goes on without the saved lines while they cannot be read, never replaces them, and joins them later', async () => {
  await writeSaved(JSON.stringify({ version: 1, events: [earlier] }));
  jest.useFakeTimers();
  const realRead = fs.readFile.bind(fs);
  let broken = true;
  const reads = jest.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
    if (broken) throw Object.assign(new Error('The disk does not answer.'), { code: 'EIO' });
    return realRead(...args);
  });
  try {
    await expect(start()).resolves.toBeUndefined();
    const now = record('machine.named', 'Machine A was named.');
    expect(shownIds()).toEqual([now.id]);
    await pass(10 * 60_000);
    expect(writeFleetFile).not.toHaveBeenCalled();
    expect(reads.mock.calls.length).toBeLessThan(20);

    broken = false;
    await pass(60_000);
    jest.useRealTimers();
    reads.mockRestore();
    await flush();
    expect(shownIds()).toEqual([earlier.id, now.id]);
    expect(await savedIds()).toEqual([earlier.id, now.id]);
  } finally {
    reads.mockRestore();
  }
});

it('writes a burst once after two seconds instead of once per event', async () => {
  jest.useFakeTimers();
  await start();
  for (let index = 0; index < 1_000; index += 1) record('machine.state', `State ${index}`);

  await pass(1_999);
  expect(writeFleetFile).not.toHaveBeenCalled();
  await pass(1);
  await fleetSavesSettled();
  expect(writeFleetFile).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
  expect(await savedIds()).toHaveLength(500);
});

it('saves at shutdown even when the save just before it failed', async () => {
  await start();
  const line = record('machine.linked', 'Machine A was linked.');
  jest.mocked(writeFleetFile).mockRejectedValueOnce(Object.assign(new Error('The disk is full.'), { code: 'ENOSPC' }));
  await flush();
  await flush();
  expect(await savedIds()).toEqual([line.id]);
});

it('leaves out only a saved line it cannot use and keeps kinds it does not know', async () => {
  const unknown = { ...earlier, id: 'from-a-newer-version', kind: 'machine.moved' };
  await writeSaved(JSON.stringify({ version: 1, events: [earlier, { id: 7 }, null, unknown] }));
  await start();
  expect(shownIds()).toEqual([earlier.id, unknown.id]);
});

it('starts with an empty list when both saved copies are broken and repairs them with the next line', async () => {
  await writeSaved('{broken');
  await start();
  expect(shownIds()).toEqual([]);
  const line = record('machine.linked', 'Machine A was linked.');
  await flush();
  expect(await savedIds()).toEqual([line.id]);
});
