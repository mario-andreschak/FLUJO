/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { Start } from '../../bin/start-values.mjs';

let data = '';
let canStart = true;
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => data, getInstallMode: () => 'npm' }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/backend/services/newVersions', () => ({
  startAnew: async (_once: unknown, choose: () => Promise<void>) => { if (canStart) await choose(); return canStart; },
}));

import { GET, POST } from '@/app/api/data-folder/route';
import { hasStartNews, noteThisStart } from '@/backend/services/theStart';
import { readRuntimeEnvironmentFile } from '@/backend/services/runtimeEnvironment';
import type { DataFolderNews, LookedInto } from '@/shared/types/dataFolder';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { readLastStart } from '../../bin/start-values.mjs';

const ADDRESS = 'http://localhost:4200/api/data-folder';
const headers = { host: 'localhost:4200' };
const saved = { FLUJO_RUNTIME_ENV_DIR: process.env.FLUJO_RUNTIME_ENV_DIR, FLUJO_START: process.env.FLUJO_START };
let root = '';

const look = async (folder: string): Promise<LookedInto> => (await GET(new NextRequest(`${ADDRESS}?look=${encodeURIComponent(folder)}`, { headers }))).json();
const news = async (): Promise<DataFolderNews> => (await GET(new NextRequest(ADDRESS, { headers }))).json();
const ask = (body: unknown) => POST(new NextRequest(ADDRESS, { method: 'POST', headers, body: JSON.stringify(body) }));
const chosen = async () => (await readRuntimeEnvironmentFile()).configured.FLUJO_DATA_DIR;

/** A start of FLUJO with its data in this folder, as the launcher says it. */
async function startIn(folder: string, how: Start['how'], given: string[] = []): Promise<void> {
  data = folder;
  const known = (globalThis as { __flujoStart?: Record<string, unknown> }).__flujoStart!;
  for (const name of Object.keys(known)) delete known[name];
  process.env.FLUJO_START = JSON.stringify({ port: '4200', given, leftOut: [], usualFolder: path.join(root, 'usual'), how } satisfies Start);
}

const withData = async (name: string) => {
  const folder = path.join(root, name);
  await fs.mkdir(path.join(folder, 'workspaces/default-workspace/db'), { recursive: true });
  await fs.writeFile(path.join(folder, 'workspaces/default-workspace/db/chat.json'), name);
  return folder;
};

beforeEach(async () => {
  canStart = true;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-data-folder-')));
  process.env.FLUJO_RUNTIME_ENV_DIR = path.join(root, 'start');
  await fs.mkdir(process.env.FLUJO_RUNTIME_ENV_DIR);
  await startIn(await withData('usual'), 'there');
});

afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
afterAll(() => {
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

it('says what is in a folder before anything counts, and gives the data a folder of its own beside other things', async () => {
  const full = await withData('full');
  await fs.mkdir(path.join(root, 'pictures'));
  await fs.writeFile(path.join(root, 'pictures/cat.png'), 'cat');
  await fs.writeFile(path.join(root, 'a file'), '');

  expect(await look(full)).toEqual({ place: full, holdsData: true });
  expect(await look(path.join(root, 'not/made/yet'))).toEqual({ place: path.join(root, 'not/made/yet'), holdsData: false });
  expect(await look(path.join(root, 'pictures'))).toEqual({ place: path.join(root, 'pictures', 'FLUJO'), holdsData: false });
  expect(await look(data)).toEqual({ problem: 'same' });
  expect(await look(path.join(data, 'workspaces/mine'))).toEqual({ problem: 'inside' });
  expect(await look('somewhere')).toEqual({ problem: 'invalid' });
  expect(await look(path.join(root, 'a file'))).toEqual({ problem: 'invalid' });
  await expect(fs.stat(path.join(root, 'not'))).rejects.toThrow('ENOENT');
  expect(await chosen()).toBeUndefined();
});

it('answers for a folder whose own FLUJO folder is a link back to it', async () => {
  const photos = path.join(root, 'photos');
  await fs.mkdir(photos);
  await fs.symlink(photos, path.join(photos, 'FLUJO'), 'junction');
  expect(await look(photos)).toEqual({ problem: 'failed' });
});

it('takes the data along while FLUJO works, and the next start finishes it', async () => {
  const to = path.join(root, 'new');
  const answer = await ask({ folder: to, how: 'taken' });
  expect(answer.status).toBe(200);
  expect((await answer.json()).moving).toMatchObject({ to });
  while (await chosen() !== to) await new Promise((resolve) => setImmediate(resolve));
  expect(await fs.readFile(path.join(to, 'workspaces/default-workspace/db/chat.json'), 'utf8')).toBe('usual');
  expect(await fs.readFile(path.join(data, 'workspaces/default-workspace/db/chat.json'), 'utf8')).toBe('usual');
  expect((await readLastStart(process.env.FLUJO_RUNTIME_ENV_DIR!)).take).toEqual({ from: data, to });
});

it('is on its way to one place only, however fast somebody asks again, and stops when asked to', async () => {
  const [first, second] = [path.join(root, 'one'), path.join(root, 'two')];
  const answers = await Promise.all([ask({ folder: first, how: 'taken' }), ask({ folder: second, how: 'taken' })]);
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  await ask({ action: 'stop' });
  while ((await news()).moving) await new Promise((resolve) => setImmediate(resolve));
  expect(await chosen()).toBeUndefined();
  expect((await news()).problem).toBeUndefined();
});

it('goes on in the folder it has when the data does not fit into the other one, says why and leaves nothing there', async () => {
  const to = path.join(root, 'full disk');
  const copy = jest.spyOn(fs, 'copyFile').mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
  await ask({ folder: to, how: 'taken' });
  while (!(await news()).problem) await new Promise((resolve) => setImmediate(resolve));
  copy.mockRestore();
  expect(await news()).toMatchObject({ folder: data, problem: { to, why: 'full' } });
  expect(await fs.readdir(to)).toEqual([]);
  expect(await chosen()).toBeUndefined();
});

it('uses the data that is there, never copies over it, and leads back to the folder before', async () => {
  const [usual, full] = [data, await withData('full')];
  expect((await ask({ folder: full, how: 'taken' })).status).toBe(409);
  expect((await ask({ folder: full, how: 'there' })).status).toBe(200);
  expect(await chosen()).toBe(full);

  await noteThisStart();
  await startIn(full, 'there');
  await noteThisStart();
  expect(await news()).toMatchObject({ folder: full, before: { folder: usual, how: 'there', isSaid: false } });

  await ask({ folder: usual, how: 'there' });
  expect(await chosen()).toBeUndefined();
});

it('says the news of another folder until somebody has read them', async () => {
  await noteThisStart();
  expect(hasStartNews()).toBe(false);
  await startIn(path.join(root, 'empty'), 'empty');
  await fs.mkdir(data);
  expect(hasStartNews()).toBe(true);
  expect((await news()).before).toBeUndefined();
  const told: string[] = [];
  const stop = followWorkspaceChanges((topic) => told.push(topic));
  await noteThisStart();
  stop();
  expect(told).toContain('versions');
  expect([hasStartNews(), (await news()).before?.how]).toEqual([true, 'empty']);
  await ask({ action: 'known' });
  expect([hasStartNews(), (await news()).before?.isSaid]).toEqual([false, true]);
});

it('chooses at once where somebody else has to start FLUJO again, and leaves a folder given outside alone', async () => {
  canStart = false;
  const to = path.join(root, 'new');
  await ask({ folder: to, how: 'empty' });
  expect([await chosen(), (await news()).isWaiting]).toEqual([to, true]);
  await startIn(data, 'there', ['FLUJO_DATA_DIR']);
  expect((await ask({ folder: path.join(root, 'other'), how: 'empty' })).status).toBe(409);
  expect(await news()).toMatchObject({ isGiven: true });
});
