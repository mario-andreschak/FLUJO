/**
 * #1577: two changes to the app list at the same moment must both be kept. Each change
 * reads the list, changes it and saves it; the storage stand-in below yields between those
 * steps the way a real disk does, so without turns the second save overwrites the first.
 */
jest.mock('@/backend/services/mcp/negotiatingClient', () => ({
  ...jest.requireActual('@/backend/services/mcp/negotiatingClient'),
  usesNegotiatingClient: jest.fn(() => false),
}));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (v: unknown) => v),
}));

type Stored = { name: string; [key: string]: unknown };
let mockStored: Stored[] = [];
/** A disk read or write ends in a later event-loop turn, so other work runs in between. */
const mockDiskPause = () => new Promise(resolve => setImmediate(resolve));
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: async () => {
    await mockDiskPause();
    return mockStored.map(config => ({ ...config }));
  },
  saveConfig: async (configs: Map<string, Stored>) => {
    await mockDiskPause();
    mockStored = [...configs.values()].map(config => ({ ...config }));
    return { success: true };
  },
}));
jest.mock('@/backend/services/mcp/tools', () => ({
  listServerTools: jest.fn(async () => ({ tools: [] })),
  callTool: jest.fn(),
}));
jest.mock('@/utils/mcp/oauthProbe', () => ({
  probeOAuthSupport: jest.fn(async () => ({ oauthCapable: false })),
}));

import { MCPService } from '@/backend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';

const app = (name: string, extra: Partial<MCPServerConfig> = {}) => ({
  name, transport: 'stdio', command: 'node', args: [`${name}.js`], env: {}, disabled: true, ...extra,
}) as MCPServerConfig;

const storedNames = () => mockStored.map(config => config.name).sort();

beforeEach(() => {
  mockStored = [];
  global.__mcp_clients?.clear();
  global.__mcp_active_transports?.clear();
});

describe('app list saves take turns (#1577)', () => {
  it('keeps both apps when two are added at the same moment', async () => {
    const service = new MCPService();
    const results = await Promise.all([
      service.updateServerConfig('first', app('first'), { add: true }),
      service.updateServerConfig('second', app('second'), { add: true }),
    ]);
    expect(results.every(result => !('error' in result))).toBe(true);
    expect(storedNames()).toEqual(['first', 'second']);
  });

  it('keeps an edit and a removal made at the same moment', async () => {
    mockStored = [app('keep'), app('gone')] as unknown as Stored[];
    const service = new MCPService();
    await Promise.all([
      service.updateServerConfig('keep', { args: ['changed.js'] }),
      service.deleteServerConfig('gone'),
    ]);
    expect(storedNames()).toEqual(['keep']);
    expect(mockStored[0].args).toEqual(['changed.js']);
  });

  it('does not store a name derived for the current screen', async () => {
    const service = new MCPService();
    await service.updateServerConfig('remote', app('remote', { shownName: 'github · Studio PC' }), { add: true });

    expect(mockStored[0].shownName).toBeUndefined();
  });

  it('refuses the second of two adds with the same name instead of merging them', async () => {
    const service = new MCPService();
    const results = await Promise.all([
      service.updateServerConfig('twin', app('twin', { args: ['one.js'] }), { createOnly: true }),
      service.updateServerConfig('twin', app('twin', { args: ['two.js'] }), { createOnly: true }),
    ]);
    expect(results.filter(result => 'error' in result)).toEqual([
      expect.objectContaining({ success: false, statusCode: 409, error: 'Server "twin" already exists' }),
    ]);
    expect(mockStored).toHaveLength(1);
    expect(mockStored[0].args).toEqual(['one.js']);
  });

  it('gives an app two people rename at the same moment the last name, and makes no second one', async () => {
    mockStored = [app('notes')] as unknown as Stored[];
    const service = new MCPService();
    const results = await Promise.all([
      service.updateServerConfig('notes', { name: 'diary' }),
      service.updateServerConfig('notes', { name: 'journal' }),
    ]);
    expect(results).toMatchObject([{ name: 'diary' }, { name: 'journal' }]);
    expect(storedNames()).toEqual(['journal']);
    expect(mockStored[0].args).toEqual(['notes.js']);
  });

  it('reaches a renamed app with a change to its old name, and leaves the new name', async () => {
    mockStored = [app('notes')] as unknown as Stored[];
    const service = new MCPService();
    await service.updateServerConfig('notes', { name: 'diary' });
    await service.updateServerConfig('notes', { favorite: true });
    await service.updateServerConfig('notes', app('notes', { folder: 'Work' }));
    expect(mockStored).toMatchObject([{ name: 'diary', favorite: true, folder: 'Work' }]);
  });

  it('means the app that has the name now, not the one that had it before', async () => {
    mockStored = [app('notes')] as unknown as Stored[];
    const service = new MCPService();
    await service.updateServerConfig('notes', { name: 'diary' });
    await service.updateServerConfig('notes', app('notes'), { add: true });
    await service.updateServerConfig('notes', { favorite: true });
    expect(mockStored.map(({ name, favorite }) => [name, favorite])).toEqual([['diary', undefined], ['notes', true]]);
  });

  it('never adds an app because of a change to one that is gone', async () => {
    const service = new MCPService();
    expect(await service.updateServerConfig('gone', app('gone'))).toMatchObject({ success: false, statusCode: 404 });
    expect(await service.updateServerConfig('gone', { name: 'other' })).toMatchObject({ success: false, statusCode: 404 });
    expect(mockStored).toEqual([]);
  });
});
