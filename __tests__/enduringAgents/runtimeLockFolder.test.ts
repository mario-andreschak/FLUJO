import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import * as workspace from '@/utils/workspace';

jest.mock('@/utils/workspace', () => {
  const real = jest.requireActual<typeof workspace>('@/utils/workspace');
  return { ...real, ensureWorkspaceDirs: jest.fn(real.ensureWorkspaceDirs) };
});

let data: string;
const before = process.env.FLUJO_DATA_DIR;
const locks = () => path.join(workspace.getWorkspaceDbDir(), '.runtime-locks');
const work = () => withWorkspaceRuntimeLock('test', async () => 'worked');

beforeEach(async () => {
  data = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-lock-folder-'));
  process.env.FLUJO_DATA_DIR = data;
});
afterEach(async () => {
  if (before === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = before;
  await fs.rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('looks through all folders of the workspace once, and again only when the folder of the locks is gone', async () => {
  const looked = jest.mocked(workspace.ensureWorkspaceDirs).mockClear();
  for (let time = 0; time < 3; time++) expect(await work()).toBe('worked');
  expect(looked).toHaveBeenCalledTimes(1);
  await fs.rm(locks(), { recursive: true, maxRetries: 10, retryDelay: 100 });
  expect(await work()).toBe('worked');
  expect(looked).toHaveBeenCalledTimes(2);
});

it('never takes a lock in a folder that a link leads to, also when it was a plain folder before', async () => {
  expect(await work()).toBe('worked');
  const elsewhere = path.join(data, 'elsewhere');
  await fs.rename(locks(), elsewhere);
  await fs.symlink(elsewhere, locks(), 'junction');
  await expect(work()).rejects.toThrow('escapes the workspace database');
});
