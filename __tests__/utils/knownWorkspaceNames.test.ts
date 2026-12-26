/** @jest-environment node */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkspace, listKnownWorkspaceNames, listWorkspaces } from '@/utils/workspace';

const earlier = process.env.FLUJO_DATA_DIR;
let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-known-workspaces-'));
  process.env.FLUJO_DATA_DIR = dataDir;
});

afterEach(async () => {
  jest.restoreAllMocks();
  if (earlier === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = earlier;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
});

it('knows a workspace that was made while somebody else was reading the list', async () => {
  const root = path.join(dataDir, 'workspaces');
  await fs.mkdir(root, { recursive: true });
  const before = await fs.readdir(root, { withFileTypes: true });
  let finish = () => {};
  const slowDisk = new Promise<void>(resolve => { finish = resolve; });
  jest.spyOn(jest.requireActual<typeof fs>('fs/promises'), 'readdir').mockImplementationOnce((async () => {
    await slowDisk;
    return before;
  }) as unknown as typeof fs.readdir);

  const reading = listWorkspaces();
  await createWorkspace('shop');
  finish();
  expect((await reading).map(({ name }) => name)).toEqual(['default-workspace']);

  expect(await listKnownWorkspaceNames()).toEqual(['default-workspace', 'shop']);
});
