jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import { readFleetFile, updateFleetFile } from '@/backend/services/fleet/store';
import { makeMachine, removeMachines, type TestMachine } from './fleetMachines';

const NAME = 'accounts.json';
let machine: TestMachine;
const file = () => path.join(machine.dir, 'fleet', NAME);
const read = () => readFleetFile<{ of: string }>(NAME, value => value as { of: string });
const save = (of: string) => machine.run(() => updateFleetFile(NAME, read, () => ({ value: { of }, result: of })));

beforeEach(async () => { machine = await makeMachine('files'); });
afterEach(removeMachines);

it('a change counts as saved when only its copy cannot be written, and the next change makes the copy too', async () => {
  await save('first');
  await fs.rm(`${file()}.bak`);
  await fs.mkdir(path.join(`${file()}.bak`, 'in the way'), { recursive: true });
  await expect(save('second')).resolves.toBe('second');
  expect(await machine.run(read)).toEqual({ of: 'second' });

  await fs.rm(`${file()}.bak`, { recursive: true, maxRetries: 10, retryDelay: 100 });
  await save('third');
  expect(JSON.parse(await fs.readFile(`${file()}.bak`, 'utf8'))).toEqual({ of: 'third' });
});

it('names both files when neither can be read, and starts fresh only when both are out of the way', async () => {
  await save('first');
  await fs.rm(file());
  await fs.writeFile(`${file()}.bak`, 'damaged');
  await expect(machine.run(read)).rejects.toMatchObject({ problem: { action: expect.stringContaining(`move ${NAME} and ${NAME}.bak away`) } });

  await fs.rm(`${file()}.bak`);
  expect(await machine.run(read)).toBeNull();
});
