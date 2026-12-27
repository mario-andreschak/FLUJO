/** Two people who save at the same moment, with the real routes and files: whatever each of them changed is there afterwards. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { ShownValues, ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';
import { StorageKey, type Settings } from '@/shared/types/storage';

jest.mock('@/utils/encryption/secure', () => ({
  ...jest.requireActual('@/utils/encryption/secure'),
  isEncryptionInitialized: async () => true,
  encryptWithPassword: async (value: string) => `cipher-${Math.random()}-of-${value.length}`,
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import { GET as readValues, POST as saveValues } from '@/app/api/env/route';
import { GET as readItem, POST as saveItem } from '@/app/api/storage/route';

const before = process.env.FLUJO_DATA_DIR;
let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'flujo-saves-'));
  process.env.FLUJO_DATA_DIR = folder;
  await mkdir(path.join(folder, 'workspaces', 'default-workspace'), { recursive: true });
});

afterEach(async () => {
  if (before === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = before;
  await rm(folder, { recursive: true, force: true });
});

const request = (address: string, body?: unknown) => new NextRequest(`http://localhost:4200${address}workspace=default-workspace`, {
  headers: { host: 'localhost:4200', 'content-type': 'application/json' },
  ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
});
const plain = (value: string) => ({ value, metadata: { isSecret: false } });
const secret = (value: string) => ({ value, metadata: { isSecret: true } });

const setAll = (variables: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  saveValues(request('/api/env?', { action: 'setAll', variables, ...more }));
const values = async (): Promise<ShownValues> => (await (await readValues(request('/api/env?'))).json()).variables;
const seenOf = (shown: ShownValues, ...names: string[]) => Object.fromEntries(names.map(name => [name, shown[name]?.revision ?? null]));

describe('values apps share', () => {
  it('keeps all of 50 saved at once', async () => {
    const names = Array.from({ length: 50 }, (_, index) => `VALUE_${index}`);
    const answers = await Promise.all(names.map(name => setAll({ [name]: plain(name) }, { seen: { [name]: null } })));
    expect(answers.map(({ status }) => status)).toEqual(names.map(() => 200));
    expect(Object.keys(await values()).sort()).toEqual([...names].sort());
  });

  it('asks the second one when both saved the same name, and takes theirs once they have seen the other', async () => {
    await setAll({ CITY: plain('Bern'), TOKEN: secret('one') });
    const seen = seenOf(await values(), 'CITY', 'TOKEN');
    expect((await setAll({ CITY: plain('Basel'), TOKEN: secret('two') }, { seen })).status).toBe(200);

    const answer = await setAll({ CITY: plain('Chur'), TOKEN: secret('three'), OTHER: plain('x') }, { seen: { ...seen, OTHER: null } });
    expect(answer.status).toBe(409);
    const { code, current } = await answer.json() as ValuesChangedMeanwhile;
    expect(code).toBe('VALUES_CHANGED_MEANWHILE');
    expect(current).toMatchObject({ CITY: plain('Basel'), TOKEN: secret('********') });
    expect(await values()).toMatchObject({ CITY: plain('Basel') });
    expect(await values()).not.toHaveProperty('OTHER');

    const now = seenOf(current as ShownValues, 'CITY', 'TOKEN');
    expect((await setAll({ CITY: plain('Chur'), TOKEN: secret('three') }, { seen: now })).status).toBe(200);
    expect(await values()).toMatchObject({ CITY: plain('Chur') });
  });

  it('asks when one removed what the other changed, whoever came first', async () => {
    await setAll({ A: plain('1'), B: plain('1') });
    const seen = seenOf(await values(), 'A', 'B');
    await Promise.all([setAll({}, { remove: ['A'], seen: { A: seen.A } }), setAll({ B: plain('2') }, { seen: { B: seen.B } })]);

    const changesRemoved = await setAll({ A: plain('2') }, { seen: { A: seen.A } });
    expect(changesRemoved.status).toBe(409);
    expect((await changesRemoved.json()).current).toEqual({ A: null });
    const removesChanged = await setAll({}, { remove: ['B'], seen: { B: seen.B } });
    expect(removesChanged.status).toBe(409);
    expect(await values()).toMatchObject({ B: plain('2') });
  });

  it('asks nobody when both want the same', async () => {
    await setAll({ A: plain('1'), B: plain('1') });
    const seen = seenOf(await values(), 'A', 'B');
    const same = () => setAll({ A: plain('2') }, { remove: ['B'], seen });
    expect((await same()).status).toBe(200);
    expect((await same()).status).toBe(200);
    expect(Object.keys(await values())).toEqual(['A']);
  });
});

describe('settings', () => {
  const start: Settings = { speech: { enabled: true }, telemetry: { enabled: true } };
  const save = (base: Settings, value: Settings) => saveItem(request('/api/storage?', { key: 'speech_settings', base, value }));
  const saved = async (): Promise<Settings & Record<string, unknown>> => {
    const { experimental: _older, ...value } = (await (await readItem(request('/api/storage?key=speech_settings&'))).json()).value;
    return value;
  };

  it('keeps 50 different changes made at once from the same page state', async () => {
    await save(start, start);
    const tutorials = Array.from({ length: 50 }, (_, index) => `t${index}`);
    await Promise.all(tutorials.map(name => save(start, { ...start, [name]: true } as Settings)));
    expect(await saved()).toEqual({ ...start, ...Object.fromEntries(tutorials.map(name => [name, true])) });
  });

  it('keeps two changes inside one group, a value one of them forgot, and answers with what is saved', async () => {
    const limits: Settings = { ...start, context: { compactionKeepTokens: 5000, historyKeepRecentMessages: 9 } };
    await save(limits, limits);
    await save(limits, { ...limits, context: { compactionKeepTokens: 5000 } });
    const answer = await save(limits, { ...limits, context: { ...limits.context, toolDescriptionMaxChars: 100 }, telemetry: { enabled: false } });
    const now = { ...start, context: { compactionKeepTokens: 5000, toolDescriptionMaxChars: 100 }, telemetry: { enabled: false } };
    expect((await answer.json()).value).toEqual(now);
    expect(await saved()).toEqual(now);
  });

  it('starts with the defaults only when nothing is saved yet', async () => {
    const chosen: Settings = { speech: { enabled: false } };
    await save(start, start);
    expect(await saved()).toEqual(start);
    await save(start, { ...start, ...chosen });
    await save(start, start);
    expect(await saved()).toEqual({ ...start, ...chosen });
  });

  it('keeps settings changed at the same time by two FLUJO processes', async () => {
    const host = globalThis as typeof globalThis & { __flujoWriteChainsV1?: Map<string, Promise<unknown>> };
    const separateBackend = async () => {
      delete host.__flujoWriteChainsV1;
      let backend!: typeof import('@/utils/storage/backend');
      await jest.isolateModulesAsync(async () => { backend = await import('@/utils/storage/backend'); });
      return backend;
    };
    const first = await separateBackend();
    const second = await separateBackend();
    await first.saveItem(StorageKey.SPEECH_SETTINGS, start);

    let reads = 0;
    let release!: () => void;
    let timer: NodeJS.Timeout;
    const sameStartingPoint = new Promise<void>(resolve => {
      release = resolve;
      timer = setTimeout(resolve, 100);
    });
    const change = (backend: typeof first, name: string) => backend.inItemTurn(StorageKey.SPEECH_SETTINGS, async saveNow => {
      const current = await backend.loadItem<Settings>(StorageKey.SPEECH_SETTINGS, start);
      reads += 1;
      if (reads === 2) release();
      await sameStartingPoint;
      await saveNow({ ...current, [name]: true });
    });

    await Promise.all([change(first, 'fromFirst'), change(second, 'fromSecond')]);
    clearTimeout(timer!);
    expect(await first.loadItem(StorageKey.SPEECH_SETTINGS, start)).toEqual({ ...start, fromFirst: true, fromSecond: true });
  });
});
