/**
 * Receiving a copy from a linked machine (#1887): only a fleet principal with `manage` may add things, keys and
 * logins also need `logins`, everything lands in the default workspace through this FLUJO's own stores, and
 * every item has its own result — a tool server whose program is missing here is stored switched off and named.
 */

const store = {
  models: [] as Array<Record<string, unknown>>,
  servers: [] as Array<Record<string, unknown>>,
  flows: [] as Array<Record<string, unknown>>,
  settings: {} as Record<string, unknown>,
  workspaces: [] as string[],
};

jest.mock('@/backend/services/flow', () => ({
  flowService: {
    loadFlows: async () => structuredClone(store.flows),
    saveFlow: jest.fn(async (flow: Record<string, unknown>) => {
      const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace') as typeof import('@/utils/workspace');
      store.workspaces.push(getCurrentWorkspace());
      store.flows = [...store.flows.filter(item => item.id !== flow.id), structuredClone(flow)];
      return { success: true };
    }),
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: async () => structuredClone(store.models),
    addModel: jest.fn(async (model: Record<string, unknown>) => {
      store.models.push(structuredClone(model));
      return { success: true, model };
    }),
    updateModel: jest.fn(async (model: Record<string, unknown>) => {
      store.models = store.models.map(item => item.id === model.id ? structuredClone(model) : item);
      return { success: true, model };
    }),
  },
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: async () => structuredClone(store.servers),
    updateServerConfig: jest.fn(async (name: string, config: Record<string, unknown>) => {
      store.servers = [...store.servers.filter(item => item.name !== name), structuredClone(config)];
      return config;
    }),
  },
}));
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  saveItem: jest.fn(async (key: string, value: unknown) => { store.settings[key] = value; }),
}));
jest.mock('@/backend/services/fleet/programCheck', () => ({
  missingPrograms: jest.fn(async (config: { command?: string }) => config.command === 'uvx' ? ['the program "uvx"'] : []),
}));
jest.mock('@/backend/services/fleet/loginRoaming', () => ({
  receiveCopiedLogin: jest.fn(async () => ({ notice: 'This machine now uses the Codex login of Laptop.' })),
}));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: jest.fn(async () => ({ card: { name: 'Laptop' } })) }));
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));

import type { FleetScope, FleetTransferItem } from '@/shared/types/fleet';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { receiveCopiedLogin } from '@/backend/services/fleet/loginRoaming';
import { receiveItems } from '@/backend/services/fleet/receive';
import { recentFleetEvents } from '@/backend/services/fleet/events';

const PEER = 'm_abcdefghijklmnopqrstuvwxyz';
const principal = (...scopes: FleetScope[]) => ({ peerId: PEER, scopes });

function transfer(kind: FleetTransferItem['item']['kind'], id: string, data: unknown, extra: Partial<FleetTransferItem> = {}): FleetTransferItem {
  return { item: { kind, id }, name: id, data, carriesSecrets: false, ...extra };
}

beforeEach(() => {
  store.models = [];
  store.servers = [];
  store.flows = [];
  store.settings = {};
  store.workspaces = [];
  jest.clearAllMocks();
});

describe('receiveItems', () => {
  it('refuses anyone who is not a linked machine with "manage"', async () => {
    await expect(receiveItems(null, { items: [] })).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'SCOPE_DENIED' }) });
    await expect(receiveItems(principal('read', 'logins'), { items: [] }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'SCOPE_DENIED', action: expect.stringContaining('"Change settings"') }) });
  });

  it('refuses keys and logins without "logins" but stores the rest', async () => {
    const result = await receiveItems(principal('manage'), {
      withSecrets: true,
      items: [
        transfer('model', 'haiku', { id: 'haiku', name: 'claude-haiku', displayName: 'Haiku', ApiKey: 'sk-plain' }, { carriesSecrets: true }),
        transfer('login', 'codex', { login: 'codex', auth: 'e30=' }, { carriesSecrets: true }),
        transfer('setting', 'theme', 'dark'),
        transfer('setting', 'experimental_settings', true),
        transfer('setting', 'theme_style', 'modern'),
        transfer('setting', 'mcp_quality_settings', { minScore: 0.5 }),
      ],
    });
    expect(result.results.map(item => [item.item.id, item.ok, item.problem?.code])).toEqual([
      ['haiku', false, 'SCOPE_DENIED'], ['codex', false, 'SCOPE_DENIED'], ['theme', true, undefined], ['experimental_settings', true, undefined], ['theme_style', true, undefined],
      ['mcp_quality_settings', true, undefined],
    ]);
    expect(modelService.addModel).not.toHaveBeenCalled();
    expect(receiveCopiedLogin).not.toHaveBeenCalled();
    expect(store.settings).toEqual({ theme: 'dark' });
  });

  it('stores keys through this machine\'s own model store with "logins"', async () => {
    const before = recentFleetEvents(500).length;
    const result = await receiveItems(principal('manage', 'logins'), {
      withSecrets: true,
      items: [transfer('model', 'haiku', { id: 'haiku', name: 'claude-haiku', displayName: 'Haiku', ApiKey: 'sk-plain' }, { carriesSecrets: true })],
    });
    expect(result.results[0]).toMatchObject({ ok: true, name: 'Haiku' });
    expect(modelService.addModel).toHaveBeenCalledWith(expect.objectContaining({ id: 'haiku', ApiKey: 'sk-plain' }), { withDeletedMembers: true });
    expect(recentFleetEvents(500).slice(before)).toEqual([expect.objectContaining({
      copy: { direction: 'from', items: [{ item: { kind: 'model', id: 'haiku' }, name: 'Haiku', ok: true }] },
    })]);
  });

  it('refuses a key that arrives with a copy made without secrets', async () => {
    const result = await receiveItems(principal('manage', 'logins'), {
      withSecrets: false,
      items: [transfer('model', 'haiku', { id: 'haiku', name: 'x', ApiKey: 'sk' }, { carriesSecrets: true })],
    });
    expect(result.results[0]).toMatchObject({ ok: false, problem: expect.objectContaining({ code: 'INVALID_REQUEST' }) });
  });

  it('keeps the key already stored here when a copy without secrets updates a model', async () => {
    store.models = [{ id: 'haiku', name: 'claude-haiku', displayName: 'Haiku', ApiKey: 'encrypted:mine' }];
    await receiveItems(principal('manage'), { items: [transfer('model', 'haiku', { id: 'haiku', name: 'claude-haiku-2', displayName: 'Haiku', ApiKey: '' })] });
    expect(modelService.updateModel).toHaveBeenCalledWith(expect.objectContaining({ name: 'claude-haiku-2', ApiKey: 'encrypted:mine' }), { withDeletedMembers: true });
  });

  it('says that the key stored here is needed again when the person replaces the model by one with another address', async () => {
    store.models = [{ id: 'gpt', name: 'gpt', displayName: 'GPT', ApiKey: 'encrypted:mine' }];
    jest.mocked(modelService.updateModel).mockResolvedValueOnce({ success: true, keyNeeded: 'api.openai.com' });
    const sent = transfer('model', 'gpt', { id: 'gpt', name: 'gpt', displayName: 'GPT', baseUrl: 'https://other.example/v1', ApiKey: '' });
    expect((await receiveItems(principal('manage'), { items: [sent] })).results[0]).toMatchObject({ ok: false, problem: { code: 'KEY_STAYS' } });
    expect(modelService.updateModel).not.toHaveBeenCalled();
    const result = await receiveItems(principal('manage'), { items: [{ ...sent, replace: true }] });
    expect(result.results[0]).toMatchObject({ ok: true, note: { code: 'key-needed', values: { place: 'api.openai.com' } } });
  });

  it('renames a model whose display name another model here already has', async () => {
    store.models = [{ id: 'other', name: 'x', displayName: 'Haiku' }];
    const result = await receiveItems(principal('manage'), { items: [transfer('model', 'haiku', { id: 'haiku', name: 'h', displayName: 'Haiku', ApiKey: '' })] });
    expect(result.results[0]).toMatchObject({ ok: true, name: 'Haiku (from Laptop)' });
  });

  it('stores a tool server whose program is missing switched off and says so', async () => {
    const result = await receiveItems(principal('manage'), {
      items: [transfer('mcp-server', 'fetch', { name: 'fetch', transport: 'stdio', command: 'uvx', args: ['mcp-server-fetch'] })],
    });
    expect(result.results[0]).toMatchObject({
      ok: false,
      problem: expect.objectContaining({ code: 'APP_PROGRAM_MISSING', message: expect.stringContaining('switched off'), action: expect.stringContaining('uvx') }),
    });
    expect(store.servers).toEqual([expect.objectContaining({ name: 'fetch', disabled: true })]);
  });

  it('keeps a tool server that is already here when the copy\'s program is missing', async () => {
    store.servers = [{ name: 'fetch', transport: 'stdio', command: 'docker' }];
    const result = await receiveItems(principal('manage'), {
      items: [transfer('mcp-server', 'fetch', { name: 'fetch', transport: 'stdio', command: 'uvx' })],
    });
    expect(result.results[0].problem).toMatchObject({
      message: 'The app "fetch" stayed as it was there. Missing on that machine: the program "uvx".',
      action: 'Install the program "uvx" there, then copy the app again.',
    });
    expect(mcpService.updateServerConfig).not.toHaveBeenCalled();
  });

  it('keeps stored secret values when a copy without secrets updates a tool server', async () => {
    store.servers = [{ name: 'gh', transport: 'stdio', command: 'npx', env: { TOKEN: { value: 'encrypted:x', metadata: { isSecret: true } } } }];
    await receiveItems(principal('manage'), {
      items: [transfer('mcp-server', 'gh', { name: 'gh', transport: 'stdio', command: 'npx', env: { TOKEN: { value: '', metadata: { isSecret: true } }, MODE: 'fast' } })],
    });
    expect(mcpService.updateServerConfig).toHaveBeenCalledWith('gh', expect.objectContaining({
      env: { TOKEN: { value: 'encrypted:x', metadata: { isSecret: true } }, MODE: 'fast' },
    }), { add: true });
  });

  it('stores agents in the default workspace and renames one whose name is taken', async () => {
    store.flows = [{ id: 'mine', name: 'Writer' }];
    const result = await receiveItems(principal('manage'), { items: [transfer('flow', 'writer', { id: 'writer', name: 'Writer', nodes: [], edges: [] })] });
    expect(result.results[0]).toMatchObject({ ok: true, name: 'Writer (from Laptop)' });
    expect(store.workspaces).toEqual(['default-workspace']);
  });

  it('passes a Codex login on to login roaming and a Claude token to the model store with its notice', async () => {
    const result = await receiveItems(principal('manage', 'logins'), {
      withSecrets: true,
      items: [
        transfer('login', 'codex', { login: 'codex', auth: 'e30=' }, { carriesSecrets: true }),
        transfer('login', 'claude:sub', { id: 'sub', name: 'claude', displayName: 'Claude Max', adapter: 'claude-cli', ApiKey: 'sk-ant-oat' }, { carriesSecrets: true }),
        transfer('login', 'antigravity', {}, { carriesSecrets: true }),
        transfer('persona', 'p1', {}),
      ],
    });
    expect(receiveCopiedLogin).toHaveBeenCalledWith(PEER, { login: 'codex', auth: 'e30=' });
    expect(result.results.map(item => [item.item.id, item.ok, item.problem?.code ?? item.notice?.slice(0, 20)])).toEqual([
      ['codex', true, 'This machine now use'],
      ['claude:sub', true, 'This is your own Cla'],
      ['antigravity', false, 'LOGIN_NOT_COPYABLE'],
      ['p1', false, 'INVALID_REQUEST'],
    ]);
  });

  it('says at once what each part of a copy brought, also when no further part comes', async () => {
    const before = recentFleetEvents(500).length;
    await receiveItems(principal('manage'), { items: [transfer('model', 'haiku', { id: 'haiku', name: 'claude-haiku', displayName: 'Haiku' })] });
    await receiveItems(principal('manage'), { items: [transfer('persona', 'writer', { memory: 'broken' })] });
    expect(recentFleetEvents(500).slice(before).map(({ copy }) => copy?.items)).toEqual([
      [{ item: { kind: 'model', id: 'haiku' }, name: 'Haiku', ok: true }],
      [expect.objectContaining({ item: { kind: 'persona', id: 'writer' }, ok: false })],
    ]);
  });

  it('refuses a broken request as a whole', async () => {
    await expect(receiveItems(principal('manage'), { items: [{ item: { kind: 'model' } }] }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST' }) });
  });
});
