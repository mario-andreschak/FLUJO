/**
 * Copying to another of the person's machines (#1887): items are read from this FLUJO's own stores, what an agent
 * or model needs is added and named, keys travel in plain text only "with secrets", and each item has its own
 * result when the other machine fails part of it.
 */

const store = {
  models: [] as Array<Record<string, unknown>>,
  servers: [] as Array<Record<string, unknown>>,
  flows: [] as Array<Record<string, unknown>>,
  settings: {} as Record<string, unknown>,
};

jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async (id: string) => structuredClone(store.flows.find(flow => flow.id === id) ?? null) },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: { loadModels: async () => structuredClone(store.models) },
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: { loadServerConfigs: async () => structuredClone(store.servers) },
}));
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: async (key: string, fallback: unknown) => key in store.settings ? store.settings[key] : fallback,
}));
jest.mock('@/backend/services/model/encryption', () => ({
  decryptApiKey: async (value: string) => value.startsWith('encrypted:') ? `plain-${value.slice('encrypted:'.length)}` : value,
}));
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: jest.fn(), updateLink: jest.fn(), listLinks: jest.fn() }));
jest.mock('@/backend/services/fleet/codexLogin', () => ({
  readCodexLogin: jest.fn(async () => null),
  envelopeOf: (login: { lastRefresh?: string }) => ({ login: 'codex', auth: 'YXV0aA==', lastRefresh: login.lastRefresh }),
}));
jest.mock('@/backend/services/fleet/loginRoaming', () => ({
  noteLoginCopied: jest.fn(async () => undefined),
  readRoamingState: jest.fn(async () => undefined),
}));

import type { FleetCopyResult, FleetLinkRecord, FleetMachineCopied, FleetReceiveRequest } from '@/shared/types/fleet';
import { fleetJson } from '@/backend/services/fleet/client';
import { getLink } from '@/backend/services/fleet/links';
import { readCodexLogin } from '@/backend/services/fleet/codexLogin';
import { noteLoginCopied, readRoamingState } from '@/backend/services/fleet/loginRoaming';
import { FleetError } from '@/backend/services/fleet/errors';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { modelService } from '@/backend/services/model';
import { copyableSettings, copyToMachine, copyToMachines, gatherCopy, validateCopyRequest } from '@/backend/services/fleet/copy';
import { waitUntil } from '../helpers/waitFor';

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';

function link(scopesHeld: FleetLinkRecord['scopesHeld'] = ['read', 'manage', 'logins', 'models', 'tools']): FleetLinkRecord {
  return {
    machineId: MACHINE,
    card: { protocol: 1, machineId: MACHINE, publicKey: 'k', name: 'Studio PC', kind: 'desktop', flujoVersion: '3.50.3', platform: 'linux', addresses: [], issuedAt: '' },
    scopesGranted: [], scopesHeld, pairedAt: '',
  };
}

const sent = () => JSON.parse((jest.mocked(fleetJson).mock.calls[0][2]!.body as string)) as FleetReceiveRequest;

beforeEach(() => {
  store.models = [
    { id: 'haiku', name: 'claude-haiku', displayName: 'Haiku', provider: 'anthropic', adapter: 'anthropic', ApiKey: 'encrypted:k1' },
    { id: 'router', name: 'router', displayName: 'Router', ApiKey: '', fallbackPolicy: { modelIds: ['haiku'] } },
    { id: 'sub', name: 'claude', displayName: 'Claude Max', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: 'encrypted:tok' },
    { id: 'codex', name: 'gpt-5.5', displayName: 'Codex', provider: 'codex', adapter: 'codex-cli', ApiKey: '' },
    { id: 'agy', name: 'gemini', displayName: 'Antigravity', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' },
  ];
  store.servers = [{
    name: 'github', transport: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'], rootPath: '/ws/mcp-servers/github', cwd: '/ws',
    env: { GITHUB_TOKEN: { value: 'encrypted:gh', metadata: { isSecret: true } }, LOG_LEVEL: { value: 'info', metadata: { isSecret: false } } },
    hostPathAccess: ['/home'], exposeAsMcpServer: true, sampling: { enabled: true, modelId: 'haiku' },
  }];
  store.flows = [
    { id: 'writer', name: 'Writer', nodes: [
      { id: 'p', type: 'process', data: { type: 'process', properties: { boundModel: 'router' } } },
      { id: 'm', type: 'mcp', data: { type: 'mcp', properties: { boundServer: 'github' } } },
      { id: 's', type: 'subflow', data: { type: 'subflow', properties: { subflowId: 'helper' } } },
    ], edges: [], createdAt: 1, updatedAt: 2, personaOwnership: { personaId: 'x' } },
    { id: 'helper', name: 'Helper', nodes: [], edges: [] },
  ];
  store.settings = { theme: 'dark' };
  jest.mocked(fleetJson).mockReset();
  jest.mocked(getLink).mockReset().mockResolvedValue(link());
  jest.mocked(readCodexLogin).mockReset().mockResolvedValue(null);
  jest.mocked(noteLoginCopied).mockClear();
  jest.mocked(readRoamingState).mockReset().mockResolvedValue(undefined);
});

describe('copyableSettings', () => {
  it('lists only the allowed settings that have a value here, so every one listed can be copied', async () => {
    store.settings = { theme: 'dark', encryption_key: 'k', speech_settings: { voice: 'a' }, memory_settings: null };
    const { settings } = await copyableSettings();
    expect(settings).toEqual(['theme', 'speech_settings']);
    const gathered = await gatherCopy({ items: settings.map(id => ({ kind: 'setting' as const, id })), withSecrets: false });
    expect(gathered.failures).toEqual([]);
  });

  it('sends the settings in the shape an older FLUJO reads as well', async () => {
    store.settings = { speech_settings: { context: { toolDescriptionMaxChars: 800 }, mcp: { requireAppLaunchClick: true } } };
    const { items } = await gatherCopy({ items: [{ kind: 'setting', id: 'speech_settings' }], withSecrets: false });
    expect(items[0].data).toMatchObject({
      context: { toolDescriptionMaxChars: 800 },
      experimental: { toolDescriptionMaxChars: 800, requireMcpAppLaunchClick: true },
    });
  });
});

describe('validateCopyRequest', () => {
  it('refuses an empty list and unknown kinds', () => {
    expect(() => validateCopyRequest({ items: [] })).toThrow(FleetError);
    expect(() => validateCopyRequest({ items: [{ kind: 'chat', id: 'x' }] })).toThrow('Each item needs a kind');
    expect(validateCopyRequest({ items: [{ kind: 'model', id: 'haiku' }] })).toEqual({ items: [{ kind: 'model', id: 'haiku' }], withSecrets: false });
  });
});

describe('gatherCopy', () => {
  it('adds what an agent needs and names who needed it', async () => {
    const { items, failures } = await gatherCopy({ items: [{ kind: 'flow', id: 'writer' }], withSecrets: false });
    expect(failures).toEqual([]);
    const byKey = Object.fromEntries(items.map(item => [`${item.item.kind}:${item.item.id}`, item]));
    expect(Object.keys(byKey).sort()).toEqual(['flow:helper', 'flow:writer', 'mcp-server:github', 'model:haiku', 'model:router'].sort());
    expect(byKey['model:router'].neededBy).toEqual({ kind: 'flow', id: 'writer' });
    expect(byKey['model:haiku'].neededBy).toEqual({ kind: 'model', id: 'router' });
    expect(byKey['flow:writer'].neededBy).toBeUndefined();
    // Members of a fallback model arrive before the model that picks between them, agents last.
    const order = items.map(item => `${item.item.kind}:${item.item.id}`);
    expect(order.indexOf('model:haiku')).toBeLessThan(order.indexOf('model:router'));
    expect(order.indexOf('mcp-server:github')).toBeLessThan(order.indexOf('flow:writer'));
    const writer = byKey['flow:writer'].data as Record<string, unknown>;
    expect(writer).not.toHaveProperty('createdAt');
    expect(writer).not.toHaveProperty('personaOwnership');
  });

  it('leaves every secret out without secrets and lists it', async () => {
    const { items } = await gatherCopy({ items: [{ kind: 'mcp-server', id: 'github' }, { kind: 'model', id: 'haiku' }], withSecrets: false });
    const server = items.find(item => item.item.kind === 'mcp-server')!;
    const model = items.find(item => item.item.kind === 'model')!;
    expect(server.carriesSecrets).toBe(false);
    expect((server.data as { env: Record<string, unknown> }).env).toEqual({
      GITHUB_TOKEN: { value: '', metadata: { isSecret: true } },
      LOG_LEVEL: { value: 'info', metadata: { isSecret: false } },
    });
    expect(server.leftOut).toEqual(['Environment variable GITHUB_TOKEN']);
    for (const field of ['rootPath', 'cwd', 'hostPathAccess', 'exposeAsMcpServer']) expect(server.data).not.toHaveProperty(field);
    expect((model.data as { ApiKey: string }).ApiKey).toBe('');
    expect(model.leftOut).toEqual(['API key']);
  });

  it('sends keys in plain text with secrets, so the receiver encrypts them with its own key', async () => {
    const { items } = await gatherCopy({ items: [{ kind: 'mcp-server', id: 'github' }], withSecrets: true });
    const server = items.find(item => item.item.kind === 'mcp-server')!;
    expect(server.carriesSecrets).toBe(true);
    expect((server.data as { env: Record<string, { value: string }> }).env.GITHUB_TOKEN.value).toBe('plain-gh');
    const model = items.find(item => item.item.id === 'haiku')!;
    expect((model.data as { ApiKey: string }).ApiKey).toBe('plain-k1');
    expect(model.neededBy).toEqual({ kind: 'mcp-server', id: 'github' });
  });

  it('adds the Codex login to a Codex model only with secrets', async () => {
    jest.mocked(readCodexLogin).mockResolvedValue({ bytes: Buffer.from('{}'), refreshedAt: 1, hash: 'h', refreshTokenHash: 'r' });
    const plain = await gatherCopy({ items: [{ kind: 'model', id: 'codex' }], withSecrets: false });
    expect(plain.items.map(item => item.item.kind)).toEqual(['model']);
    expect(plain.items[0]).toMatchObject({ notice: expect.stringMatching(/Codex login/), note: { code: 'codex-login' } });
    const secret = await gatherCopy({ items: [{ kind: 'model', id: 'codex' }], withSecrets: true });
    expect(secret.items.map(item => `${item.item.kind}:${item.item.id}`)).toEqual(['login:codex', 'model:codex']);
    expect(secret.items[0]).toMatchObject({ carriesSecrets: true, neededBy: { kind: 'model', id: 'codex' } });
  });

  it('copies a Claude setup-token with its notice and refuses Antigravity sign-ins', async () => {
    const { items, failures } = await gatherCopy({
      items: [{ kind: 'login', id: 'claude:sub' }, { kind: 'login', id: 'antigravity' }, { kind: 'model', id: 'agy' }],
      withSecrets: true,
    });
    const claude = items.find(item => item.item.id === 'claude:sub')!;
    expect(claude).toMatchObject({ notice: expect.stringMatching(/your own Claude subscription/), note: { code: 'claude-login' } });
    expect((claude.data as { ApiKey: string }).ApiKey).toBe('plain-tok');
    expect(failures).toEqual([expect.objectContaining({
      item: { kind: 'login', id: 'antigravity' },
      problem: expect.objectContaining({ code: 'LOGIN_NOT_COPYABLE', action: 'Sign in on that machine.' }),
    })]);
    expect(items.find(item => item.item.id === 'agy')).toMatchObject({ notice: expect.stringMatching(/Sign in on that machine/), note: { code: 'antigravity-login' } });
  });

  it('reports items that cannot be copied instead of dropping them', async () => {
    const { items, failures } = await gatherCopy({
      items: [{ kind: 'model', id: 'gone' }, { kind: 'persona', id: 'p1' }, { kind: 'setting', id: 'theme' }, { kind: 'setting', id: 'encryption_key' }, { kind: 'login', id: 'codex' }],
      withSecrets: false,
    });
    expect(items.map(item => item.item.id)).toEqual(['theme']);
    expect(items[0].data).toBe('dark');
    expect(failures.map(failure => [failure.item.id, failure.problem?.code])).toEqual([
      ['gone', 'INVALID_REQUEST'], ['p1', 'INVALID_REQUEST'], ['encryption_key', 'INVALID_REQUEST'], ['codex', 'INVALID_REQUEST'],
    ]);
  });
});

describe('copyToMachine', () => {
  it('sends the items to the other machine and merges its results with the local failures', async () => {
    jest.mocked(fleetJson).mockImplementation(async (_id, _path, init) => {
      const body = JSON.parse(init!.body as string) as FleetReceiveRequest;
      return { results: body.items.map(item => item.item.id === 'helper'
        ? { item: item.item, ok: false, problem: { code: 'INVALID_REQUEST', message: 'This agent could not be saved here.', at: '' } }
        : { item: item.item, ok: true, name: item.name }) } satisfies FleetCopyResult;
    });
    const result = await copyToMachine(MACHINE, { items: [{ kind: 'flow', id: 'writer' }, { kind: 'persona', id: 'p' }], withSecrets: false });
    expect(jest.mocked(fleetJson)).toHaveBeenCalledWith(MACHINE, '/api/fleet/receive?keys=none', expect.objectContaining({ method: 'POST' }));
    expect(sent().withSecrets).toBe(false);
    expect(result.results).toHaveLength(6);
    expect(result.results.filter(item => !item.ok).map(item => item.item.id).sort()).toEqual(['helper', 'p']);
    expect(result.problem).toMatchObject({ code: 'COPY_PARTIAL', message: '2 of 6 items could not be copied.' });
  });

  it('sends to several machines at the same time, and each one is told as soon as it is done', async () => {
    const [FAILS, QUICK, SLOW] = ['f', 'q', 's'].map(letter => `m_${letter.repeat(26)}`);
    jest.mocked(getLink).mockImplementation(async machineId => machineId === FAILS ? null : { ...link(), machineId });
    const slow = Promise.withResolvers<void>();
    jest.mocked(fleetJson).mockImplementation(async (machineId, _path, init) => {
      if (machineId === SLOW) await slow.promise;
      return { results: (JSON.parse(init!.body as string) as FleetReceiveRequest).items.map(({ item }) => ({ item, ok: true })) } as FleetCopyResult;
    });
    const told: FleetMachineCopied[] = [];
    const gathered = jest.spyOn(modelService, 'loadModels');
    const copying = copyToMachines([SLOW, FAILS, QUICK, QUICK], { items: [{ kind: 'model', id: 'haiku' }], withSecrets: false }, copied => { told.push(copied); });
    await waitUntil(() => told.length === 2);
    expect(new Map(told.map(({ machineId, result, problem }) => [machineId, problem?.code ?? result?.results.length]))).toEqual(new Map<string, unknown>([[FAILS, 'NOT_LINKED'], [QUICK, 1]]));
    slow.resolve();
    await copying;
    expect(gathered).toHaveBeenCalledTimes(1);
    expect(told[2]).toMatchObject({ machineId: SLOW, result: { results: [{ ok: true }] } });
  });

  it('sends any number of items, part by part', async () => {
    store.models = Array.from({ length: 250 }, (_, index) => ({ id: `m${index}`, name: `model-${index}`, provider: 'openai', ApiKey: '' }));
    jest.mocked(fleetJson).mockImplementation(async (_machine, _path, init) => {
      const body = JSON.parse(init!.body as string) as FleetReceiveRequest;
      return { results: body.items.map(({ item }) => ({ item, ok: true })) } as FleetCopyResult;
    });
    const request = validateCopyRequest({ items: store.models.map(model => ({ kind: 'model', id: model.id })) });
    const result = await copyToMachine(MACHINE, request);
    expect(jest.mocked(fleetJson)).toHaveBeenCalledTimes(3);
    expect(result.results.filter(entry => entry.ok)).toHaveLength(250);
  });

  it('counts a user name and password inside an address as a login, so such a copy never takes the home network', async () => {
    store.models.push({ id: 'ollama', name: 'llama', displayName: 'Ollama at home', ApiKey: '', baseUrl: 'https://me:pw@ollama.home/v1' });
    store.servers.push({ name: 'notes', transport: 'streamable', serverUrl: 'https://me:pw@notes.home/mcp' });
    const pick = [{ kind: 'model' as const, id: 'ollama' }, { kind: 'mcp-server' as const, id: 'notes' }];
    const kept = await gatherCopy({ items: pick, withSecrets: true });
    const keptModel = kept.items.find(item => item.item.id === 'ollama')!;
    const keptServer = kept.items.find(item => item.item.id === 'notes')!;
    expect([keptModel.carriesSecrets, keptServer.carriesSecrets]).toEqual([true, true]);
    expect((keptModel.data as { baseUrl: string }).baseUrl).toBe('https://me:pw@ollama.home/v1');
    expect((keptServer.data as { serverUrl: string }).serverUrl).toBe('https://me:pw@notes.home/mcp');
    const left = await gatherCopy({ items: pick, withSecrets: false });
    const leftModel = left.items.find(item => item.item.id === 'ollama')!;
    const leftServer = left.items.find(item => item.item.id === 'notes')!;
    expect((leftModel.data as { baseUrl: string }).baseUrl).toBe('https://ollama.home/v1');
    expect((leftServer.data as { serverUrl: string }).serverUrl).toBe('https://notes.home/mcp');
    expect(leftServer.leftOut).toContain('User name and password inside the address');
    jest.mocked(fleetJson).mockResolvedValue({ results: [] });
    await copyToMachine(MACHINE, { items: [{ kind: 'model', id: 'ollama' }], withSecrets: true });
    expect(jest.mocked(fleetJson)).toHaveBeenCalledWith(MACHINE, '/api/fleet/receive', expect.objectContaining({ method: 'POST' }));
  });

  it('marks every item failed with the other side\'s own words when the call fails', async () => {
    jest.mocked(fleetJson).mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'Studio PC is not reachable.', { detail: 'last seen 2 h ago' }));
    const result = await copyToMachine(MACHINE, { items: [{ kind: 'model', id: 'haiku' }], withSecrets: false });
    expect(result.results).toEqual([expect.objectContaining({ ok: false, problem: expect.objectContaining({ code: 'PEER_UNREACHABLE', detail: 'last seen 2 h ago' }) })]);
  });

  it('records this machine as the home of a Codex login it copied', async () => {
    const login = { bytes: Buffer.from('{}'), refreshedAt: 5, lastRefresh: '2026-12-20T10:00:00Z', hash: 'h', refreshTokenHash: 'r' };
    jest.mocked(readCodexLogin).mockResolvedValue(login);
    jest.mocked(fleetJson).mockImplementation(async (_id, _path, init) => ({
      results: (JSON.parse(init!.body as string) as FleetReceiveRequest).items.map(item => ({ item: item.item, ok: true })),
    }));
    await copyToMachine(MACHINE, { items: [{ kind: 'login', id: 'codex' }], withSecrets: true });
    expect(jest.mocked(fleetJson)).toHaveBeenCalledWith(MACHINE, '/api/fleet/receive', expect.objectContaining({ method: 'POST' }));
    expect(sent().items[0]).toMatchObject({ item: { kind: 'login', id: 'codex' }, carriesSecrets: true, data: { login: 'codex' } });
    expect(noteLoginCopied).toHaveBeenCalledWith(MACHINE, login);
  });

  it('does not pass on a Codex login this machine only holds a copy of, and names its home', async () => {
    const HOME = 'm_hhhhhhhhhhhhhhhhhhhhhhhhhh';
    const login = { bytes: Buffer.from('{}'), refreshedAt: 5, lastRefresh: '2026-12-20T10:00:00Z', hash: 'h', refreshTokenHash: 'r' };
    jest.mocked(readCodexLogin).mockResolvedValue(login);
    jest.mocked(readRoamingState).mockResolvedValue({ home: HOME, copies: [], pending: [], refreshedAt: 5, usedRefreshTokens: [] });
    jest.mocked(getLink).mockImplementation(async (id: string) => (id === HOME ? { ...link(), machineId: HOME, localName: 'Laptop' } : link()));
    const result = await copyToMachine(MACHINE, { items: [{ kind: 'login', id: 'codex' }], withSecrets: true });
    expect(result.results).toEqual([expect.objectContaining({
      ok: false, problem: expect.objectContaining({ code: 'LOGIN_NOT_COPYABLE', action: expect.stringContaining('from Laptop') }),
    })]);
    expect(fleetJson).not.toHaveBeenCalled();
    expect(noteLoginCopied).not.toHaveBeenCalled();
  });

  it('passes the Codex login on once the machine it came from is no longer linked', async () => {
    const HOME = 'm_hhhhhhhhhhhhhhhhhhhhhhhhhh';
    jest.mocked(readCodexLogin).mockResolvedValue({ bytes: Buffer.from('{}'), refreshedAt: 5, lastRefresh: '2026-12-20T10:00:00Z', hash: 'h', refreshTokenHash: 'r' });
    jest.mocked(readRoamingState).mockResolvedValue({ home: HOME, copies: [], pending: [], refreshedAt: 5, usedRefreshTokens: [] });
    jest.mocked(getLink).mockImplementation(async (id: string) => (id === HOME ? null : link()));
    const gathered = await gatherCopy({ items: [{ kind: 'login', id: 'codex' }], withSecrets: true });
    expect(gathered.failures).toEqual([]);
    expect(gathered.items.map(item => item.item.id)).toEqual(['codex']);
  });

  it('names the machine the way this FLUJO calls it in the activity line', async () => {
    jest.mocked(getLink).mockResolvedValue({ ...link(), localName: 'Machine B' });
    jest.mocked(fleetJson).mockResolvedValue({ results: [{ item: { kind: 'model', id: 'haiku' }, ok: true, name: 'Haiku' }] });
    const before = recentFleetEvents(500).length;
    await copyToMachine(MACHINE, { items: [{ kind: 'model', id: 'haiku' }], withSecrets: false });
    expect(recentFleetEvents(500).slice(before)).toEqual([expect.objectContaining({
      text: 'Copied 1 item to Machine B.',
      copy: { direction: 'to', items: [{ item: { kind: 'model', id: 'haiku' }, name: 'Haiku', ok: true }] },
    })]);
  });

  it('refuses before reading anything when the other machine does not allow it', async () => {
    jest.mocked(getLink).mockResolvedValue(link(['read', 'manage']));
    await expect(copyToMachine(MACHINE, { items: [{ kind: 'model', id: 'haiku' }], withSecrets: true }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'SCOPE_DENIED', action: expect.stringContaining('"Copy logins"') }) });
    jest.mocked(getLink).mockResolvedValue(null);
    await expect(copyToMachine(MACHINE, { items: [{ kind: 'model', id: 'haiku' }], withSecrets: false }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'NOT_LINKED' }) });
    expect(fleetJson).not.toHaveBeenCalled();
  });
});
