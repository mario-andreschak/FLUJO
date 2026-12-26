import { promises as fs } from 'node:fs';
import type { LostWithContainer } from '@/shared/types/waitingSave';

const variables = ['FLUJO_CONTAINER', 'FLUJO_DATA_DIR', 'FLUJO_FLEET_KIND', 'FLUJO_WORKER_MODE'] as const;
const before = Object.fromEntries(variables.map(name => [name, process.env[name]]));
const mount = (place: string, kind = 'ext4') => `600 500 8:1 /var/lib/docker/volumes/x/_data ${place} rw,relatime master:1 - ${kind} /dev/sda1 rw`;
const image = '500 400 0:50 / / rw,relatime master:9 - overlay overlay rw';

beforeEach(() => {
  jest.resetModules();
  for (const name of variables) delete process.env[name];
  Object.assign(process.env, { FLUJO_CONTAINER: '1', FLUJO_DATA_DIR: '/app/data' });
});
afterEach(() => {
  jest.restoreAllMocks();
  for (const name of variables) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
});

async function lostWith(...mounts: string[]): Promise<LostWithContainer | undefined> {
  jest.spyOn(fs, 'readFile').mockResolvedValue([image, mount('/etc/hosts'), ...mounts, ''].join('\n'));
  return (await import('@/backend/services/workspace/lostWithContainer')).lostWithContainer();
}

it.each([
  ['nothing with a volume for the data folder', [mount('/app/data'), mount('/app/data/workspaces')], undefined],
  ['nothing when a folder around it is kept', [mount('/app')], undefined],
  ['what belongs to the installation when only the workspaces are kept', [mount('/app/data/workspaces'), mount('/app/data/workspaces/default-workspace/db')], 'installation'],
  ['everything without a volume', [], 'everything'],
  ['everything with a folder in memory', [mount('/app/data', 'tmpfs')], 'everything'],
  ['everything with a volume whose name only begins the same', [mount('/app/data-old')], 'everything'],
])('says that an update takes away %s', async (_what, mounts, lost) => { expect(await lostWith(...mounts)).toBe(lost); });

it.each(['FLUJO_FLEET_KIND', 'FLUJO_WORKER_MODE'])('leaves a machine another FLUJO looks after alone (%s)', async name => {
  process.env[name] = name === 'FLUJO_WORKER_MODE' ? '1' : 'docker';
  expect(await lostWith()).toBeUndefined();
});

it('asks nothing outside of a container', async () => {
  delete process.env.FLUJO_CONTAINER;
  expect(await lostWith()).toBeUndefined();
});
