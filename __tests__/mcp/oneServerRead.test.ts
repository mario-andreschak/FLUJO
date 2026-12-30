import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfigs, saveConfig } from '@/backend/services/mcp/config';
import { withServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import { StorageKey } from '@/shared/types/storage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { loadItem, saveItem } from '@/utils/storage/backend';

jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual('@/utils/storage/backend');
  return { ...actual, loadItem: jest.fn(actual.loadItem) };
});

const readsOfAllApps = () => jest.mocked(loadItem).mock.calls.filter(([key]) => key === StorageKey.MCP_SERVERS).length;

describe('the settings of one app', () => {
  const previous = process.env.FLUJO_DATA_DIR;
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-one-app-'));
    process.env.FLUJO_DATA_DIR = dir;
    await saveItem(StorageKey.MCP_SERVERS, Object.fromEntries(Array.from({ length: 200 }, (_, number) =>
      [`app-${number}`, { transport: 'stdio', command: 'node', args: [`${number}.js`], env: { KEY: 'value' }, source: { type: 'local' } }])));
    jest.mocked(loadItem).mockClear();
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('are found without reading the settings of all apps again for each app', async () => {
    const all = await loadServerConfigs() as MCPServerConfig[];
    jest.mocked(loadItem).mockClear();
    const each = await Promise.all(all.map(({ name }) => loadServerConfigs(name)));
    expect(each).toEqual(all.map((config) => [config]));
    expect(readsOfAllApps()).toBeLessThanOrEqual(1);
    expect(await loadServerConfigs('unknown')).toEqual([]);
  });

  it('are the saved ones after every change, and nobody can change them for the others', async () => {
    const [mine] = await loadServerConfigs('app-7') as MCPServerConfig[];
    Object.assign(mine, { disabled: true });
    (mine as { args: string[] }).args.push('--mine');
    Object.assign(mine.env, { KEY: 'mine' });
    expect((await loadServerConfigs('app-7') as MCPServerConfig[])[0]).toMatchObject({ disabled: false, args: ['7.js'], env: { KEY: 'value' } });

    const all = await loadServerConfigs() as MCPServerConfig[];
    const changed = new Map(all.filter(({ name }) => name !== 'app-8').map((config) =>
      [config.name, config.name === 'app-7' ? { ...config, disabled: true } : config]));
    await withServerConfigTurn((turn) => saveConfig(changed, turn));
    expect((await loadServerConfigs('app-7') as MCPServerConfig[])[0].disabled).toBe(true);
    expect(await loadServerConfigs('app-8')).toEqual([]);
  });
});
