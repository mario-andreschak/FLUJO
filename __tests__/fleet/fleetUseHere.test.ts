/**
 * "Use here" (#1884, #1954): another machine's model or agent becomes a Fleet model whose address is this FLUJO's
 * relay, and its tool server a streamable tool server pointing at the tool relay. The relays check their own token,
 * pass the request through the fleet link and stream the answer back as it arrives.
 */

const store = {
  models: [] as Array<Record<string, unknown>>,
  servers: [] as Array<Record<string, unknown>>,
  relay: { tokens: [] } as unknown,
  modelsUnreadable: false,
};

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: async () => structuredClone(store.models),
    addModel: jest.fn(async (model: Record<string, unknown>) => { store.models.push(structuredClone(model)); return { success: true, model }; }),
    updateModel: jest.fn(async (model: Record<string, unknown>) => {
      store.models = store.models.map(item => item.id === model.id ? structuredClone(model) : item);
      return { success: true, model };
    }),
  },
}));
jest.mock('@/backend/services/model/storedModels', () => ({
  loadStoredModels: async () => {
    if (store.modelsUnreadable) throw new Error('The credential store is being moved; models.json cannot be read yet.');
    return { models: structuredClone(store.models), healed: 0 };
  },
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: async () => structuredClone(store.servers),
    updateServerConfig: jest.fn(async (name: string, config: Record<string, unknown>) => {
      const former = store.servers.find(item => item.name === name);
      store.servers = [...store.servers.filter(item => item !== former), structuredClone({ ...former, ...config })];
      return config;
    }),
  },
}));
jest.mock('@/backend/services/fleet/store', () => ({
  ...jest.requireActual<object>('@/backend/services/fleet/store'),
  readFleetState: async () => structuredClone(store.relay),
  updateFleetState: async (_name: string, _fallback: unknown, change: (state: unknown) => { value: unknown; result: unknown }) => {
    const { value, result } = change(structuredClone(store.relay));
    store.relay = value;
    return result;
  },
}));
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(),
  listLinks: jest.fn(),
  linkName: (link: { localName?: string; card: { name: string }; machineId: string }) => link.localName || link.card.name || link.machineId,
}));
jest.mock('@/backend/services/fleet/linkStore', () => ({
  ...jest.requireActual<object>('@/backend/services/fleet/linkStore'),
  readActiveLink: (machineId: string) => jest.requireMock<{ getLink: (id: string) => unknown }>('@/backend/services/fleet/links').getLink(machineId),
}));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ localOrigin: () => 'http://127.0.0.1:4200' }));

import type { FleetLinkRecord, FleetOffers } from '@/shared/types/fleet';
import { fleetFetch, fleetJson } from '@/backend/services/fleet/client';
import { getLink, listLinks } from '@/backend/services/fleet/links';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { FleetError } from '@/backend/services/fleet/errors';
import { machineOffers } from '@/backend/services/fleet/offers';
import { relayedServerReachesAll } from '@/backend/services/fleet/relayTokens';
import { findOffered, makeUsableHere, renewKeyOfApp, validateUseRequest } from '@/backend/services/fleet/use';
import { POST as responsesRelay } from '@/app/api/fleet/machines/[machineId]/v1/responses/route';
import { GET as modelsRelay } from '@/app/api/fleet/machines/[machineId]/v1/models/route';
import { POST as mcpRelay } from '@/app/api/fleet/machines/[machineId]/mcp/[server]/route';
import { GET as appListRoute } from '@/app/api/mcp/servers/route';
import { POST as useRoute } from '@/app/api/fleet/machines/[machineId]/use/route';

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const OTHER = 'm_zyxwvutsrqponmlkjihgfedcba';

const OFFERS: FleetOffers = {
  models: [{ id: 'm1', name: 'Qwen 3.5', callAs: 'model-Qwen 3.5', provider: 'ollama' }],
  agents: [{ id: 'default-agent', name: 'FLUJO', callAs: 'flow-FLUJO', isDefault: true }, { id: 'w', name: 'Writer', callAs: 'flow-Writer' }],
  tools: [{ name: 'github', enabled: true }, { name: 'off', enabled: false }],
};

function link(scopesHeld: FleetLinkRecord['scopesHeld'] = ['read', 'models', 'tools'], machineId = MACHINE, name = 'GPU Box', localName?: string): FleetLinkRecord {
  return {
    machineId,
    card: { protocol: 1, machineId, publicKey: 'k', name, kind: 'runpod', flujoVersion: '3.50.3', platform: 'linux', addresses: [], issuedAt: '' },
    scopesGranted: [], scopesHeld, pairedAt: '', ...(localName ? { localName } : {}),
  };
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });

beforeEach(() => {
  store.models = [];
  store.servers = [];
  store.relay = { tokens: [] };
  store.modelsUnreadable = false;
  jest.clearAllMocks();
  jest.mocked(getLink).mockResolvedValue(link());
  jest.mocked(listLinks).mockResolvedValue([link()]);
  jest.mocked(fleetJson).mockResolvedValue(structuredClone(OFFERS));
});

describe('choosing what to use', () => {
  it('finds an offer by id, name or the name it answers to', () => {
    expect(findOffered(OFFERS, 'model', 'm1')?.name).toBe('Qwen 3.5');
    expect(findOffered(OFFERS, 'model', 'qwen 3.5')?.id).toBe('m1');
    expect(findOffered(OFFERS, 'agent', 'flow-Writer')?.id).toBe('w');
    expect(findOffered(OFFERS, 'agent', 'nobody')).toBeUndefined();
  });

  it('refuses a request without kind or id', () => {
    expect(() => validateUseRequest({ kind: 'printer', id: 'x' })).toThrow(FleetError);
    expect(validateUseRequest({ kind: 'agent', id: ' Writer ' })).toEqual({ kind: 'agent', id: 'Writer' });
  });
});

describe('makeUsableHere', () => {
  it('learns whether an app reaches every file of its machine, also for one used here before the machine said so', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    expect(await relayedServerReachesAll(MACHINE, 'github')).toBeUndefined();
    jest.mocked(fleetJson).mockResolvedValue({ ...OFFERS, tools: [{ name: 'github', enabled: true, wholeComputer: true }] });
    await machineOffers(MACHINE);
    expect(await relayedServerReachesAll(MACHINE, 'github')).toBe(true);
  });

  it('adds another machine\'s agent as a Fleet model whose address is the relay, and updates it the second time', async () => {
    const first = await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    expect(first).toMatchObject({ kind: 'agent', machineId: MACHINE, name: 'Writer · GPU Box', updated: false });
    expect(store.models).toEqual([expect.objectContaining({
      id: first.localId, name: 'flow-Writer', displayName: 'Writer · GPU Box', provider: 'fleet', adapter: 'fleet',
      baseUrl: `http://127.0.0.1:4200/api/fleet/machines/${MACHINE}/v1`, supportsTools: true,
      fleet: { machineId: MACHINE, offered: 'Writer', callAs: 'flow-Writer', kind: 'agent', shownAs: 'Writer · GPU Box' },
      ApiKey: expect.stringMatching(/^flujo-fleet-relay-/),
    })]);
    expect(fleetJson).toHaveBeenCalledWith(MACHINE, '/api/fleet/offers', expect.anything());
    const second = await makeUsableHere(MACHINE, { kind: 'agent', id: 'flow-Writer' });
    expect(second).toMatchObject({ localId: first.localId, updated: true });
    expect(store.models).toHaveLength(1);
  });

  it('names a model with the name this FLUJO gives the machine, and keeps a name the person chose', async () => {
    jest.mocked(getLink).mockResolvedValue(link(undefined, MACHINE, 'GPU Box', 'Fly.io 1'));
    const used = await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    expect(used.name).toBe('Qwen 3.5 · Fly.io 1');
    expect(store.models[0]).toMatchObject({ name: 'model-Qwen 3.5', fleet: { kind: 'model', offered: 'Qwen 3.5' } });
    store.models[0].displayName = 'My Qwen';
    await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    expect(store.models[0].displayName).toBe('My Qwen');
  });

  it('writes no English description, drops one it wrote before and keeps one the person wrote', async () => {
    await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    expect(store.models[0].description).toBeUndefined();
    store.models[0].description = 'Model "Qwen 3.5" running on GPU Box, reached through Fleet.';
    await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    expect(store.models[0].description).toBeUndefined();
    store.models[0].description = 'Fast drafts';
    await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    expect(store.models[0].description).toBe('Fast drafts');
  });

  it('keeps the models of two machines apart: each has its own id, relay address and key', async () => {
    jest.mocked(getLink).mockImplementation(async machineId => link(undefined, machineId, machineId === MACHINE ? 'Fly.io 1' : 'Fly.io 2'));
    jest.mocked(fleetJson).mockImplementation(async () => structuredClone(OFFERS));
    const one = await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    const two = await makeUsableHere(OTHER, { kind: 'model', id: 'Qwen 3.5' });
    expect(one.localId).not.toBe(two.localId);
    const [first, second] = store.models;
    expect(first).toMatchObject({ id: one.localId, displayName: 'Qwen 3.5 · Fly.io 1', baseUrl: expect.stringContaining(`/machines/${MACHINE}/v1`), fleet: { machineId: MACHINE } });
    expect(second).toMatchObject({ id: two.localId, displayName: 'Qwen 3.5 · Fly.io 2', baseUrl: expect.stringContaining(`/machines/${OTHER}/v1`), fleet: { machineId: OTHER } });
    expect(first.ApiKey).not.toBe(second.ApiKey);

    jest.mocked(fleetFetch).mockImplementation(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
    const ask = (key: unknown, machineId: string) => responsesRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId }));
    expect((await ask(first.ApiKey, OTHER)).status).toBe(403);
    expect((await ask(second.ApiKey, MACHINE)).status).toBe(403);
    expect((await ask(first.ApiKey, MACHINE)).status).toBe(200);
    expect((await ask(second.ApiKey, OTHER)).status).toBe(200);
    expect(jest.mocked(fleetFetch).mock.calls.map(call => call[0])).toEqual([MACHINE, OTHER]);
  });

  it('gives the model of a second machine with the same name a name of its own', async () => {
    jest.mocked(getLink).mockImplementation(async machineId => link(undefined, machineId, 'FLUJO'));
    await makeUsableHere(MACHINE, { kind: 'model', id: 'Qwen 3.5' });
    const second = await makeUsableHere(OTHER, { kind: 'model', id: 'Qwen 3.5' });
    expect(store.models.map(model => model.displayName)).toEqual(['Qwen 3.5 · FLUJO', `Qwen 3.5 · FLUJO (${OTHER.slice(2, 8)})`]);
    expect(second.name).toBe(`Qwen 3.5 · FLUJO (${OTHER.slice(2, 8)})`);
  });

  it('adds another machine\'s app without putting an English "on" in its saved name', async () => {
    const result = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'GitHub' });
    expect(result).toMatchObject({ kind: 'tool-server', localId: 'github-gpu-box', updated: false });
    expect(store.servers).toEqual([expect.objectContaining({
      name: 'github-gpu-box', transport: 'streamable', disabled: false,
      serverUrl: `http://127.0.0.1:4200/api/fleet/machines/${MACHINE}/mcp/github`,
      headers: { Authorization: { value: expect.stringMatching(/^Bearer flujo-fleet-relay-/), metadata: { isSecret: true } } },
    })]);
    expect(mcpService.updateServerConfig).toHaveBeenCalledWith(
      'github-gpu-box',
      expect.objectContaining({ name: 'github-gpu-box' }),
      { createOnly: true },
    );
  });

  it('keeps apps from two machines with the same name as separate saved entries', async () => {
    jest.mocked(getLink).mockImplementation(async machineId => link(undefined, machineId, 'Studio PC'));
    const first = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const second = await makeUsableHere(OTHER, { kind: 'tool-server', id: 'github' });

    expect(first).toMatchObject({ localId: 'github-studio-pc', updated: false });
    expect(second).toMatchObject({ localId: `github-studio-pc-${OTHER.slice(2, 8)}`, updated: false });
    expect(store.servers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: first.localId, serverUrl: expect.stringContaining(`/machines/${MACHINE}/mcp/github`) }),
      expect.objectContaining({ name: second.localId, serverUrl: expect.stringContaining(`/machines/${OTHER}/mcp/github`) }),
    ]));
  });

  it('never replaces a hand-made app whose name matches the generated name', async () => {
    store.servers = [{
      name: 'github-gpu-box', transport: 'stdio', command: 'github-local', disabled: false,
    }];
    const result = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });

    expect(result).toMatchObject({ localId: `github-gpu-box-${MACHINE.slice(2, 8)}`, updated: false });
    expect(store.servers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'github-gpu-box', command: 'github-local' }),
      expect.objectContaining({ name: result.localId, serverUrl: expect.stringContaining(`/machines/${MACHINE}/mcp/github`) }),
    ]));
  });

  it('heals a simultaneous name collision without replacing the app that won it', async () => {
    jest.mocked(mcpService.updateServerConfig).mockImplementationOnce(async (name) => {
      store.servers.push({ name, transport: 'stdio', command: 'already-saved', disabled: false });
      return { success: false, error: 'That app name already exists.', statusCode: 409 };
    });

    const result = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });

    expect(result.localId).toBe(`github-gpu-box-${MACHINE.slice(2, 8)}`);
    expect(store.servers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'github-gpu-box', command: 'already-saved' }),
      expect.objectContaining({ name: result.localId, serverUrl: expect.stringContaining(`/machines/${MACHINE}/mcp/github`) }),
    ]));
  });

  it('updates the same app when it already points at that machine and tool', async () => {
    const first = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const second = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });

    expect(second).toMatchObject({ localId: first.localId, updated: true });
    expect(store.servers).toHaveLength(1);
    expect(mcpService.updateServerConfig).toHaveBeenLastCalledWith(
      first.localId,
      expect.objectContaining({ name: first.localId }),
      { createOnly: false },
    );
  });

  it('gives a new key to every entry that stands for the same app', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const [app] = store.servers;
    store.servers.push({ ...app, name: 'copy of it' }, { ...app, name: 'another app', serverUrl: `${String(app.serverUrl)}-2` });
    await renewKeyOfApp(String(app.serverUrl));
    const keyOf = (name: unknown) => store.servers.find(item => item.name === name)!.headers;
    expect(keyOf(app.name)).not.toEqual(app.headers);
    expect(keyOf('copy of it')).toEqual(keyOf(app.name));
    expect(keyOf('another app')).toEqual(app.headers);
  });

  it('says plainly what is missing', async () => {
    await expect(makeUsableHere(MACHINE, { kind: 'model', id: 'gpt-9' }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST', message: 'GPU Box has no model called "gpt-9".' }) });
    jest.mocked(getLink).mockResolvedValue(link(['read']));
    await expect(makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'SCOPE_DENIED', action: expect.stringContaining('"Use apps"') }) });
  });

  it('answers the person\'s own request through the route with 201 and the problem on failure, and refuses one without the owner mark (#1894)', async () => {
    const exposure = process.env.FLUJO_EXPOSURE_MODE;
    process.env.FLUJO_EXPOSURE_MODE = 'localhost';
    try {
      const owner = { host: '127.0.0.1:4200', 'content-type': 'application/json', 'x-flujo-owner-action': '1' };
      const ok = await useRoute(new Request('http://127.0.0.1:4200/api', { method: 'POST', headers: owner, body: JSON.stringify({ kind: 'model', id: 'Qwen 3.5' }) }), params({ machineId: MACHINE }));
      expect(ok.status).toBe(201);
      const bad = await useRoute(new Request('http://127.0.0.1:4200/api', { method: 'POST', headers: owner, body: '{}' }), params({ machineId: MACHINE }));
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({ error: expect.any(String), problem: { code: 'INVALID_REQUEST' } });
      const unmarked = await useRoute(new Request('http://127.0.0.1:4200/api', { method: 'POST', body: JSON.stringify({ kind: 'model', id: 'Qwen 3.5' }) }), params({ machineId: MACHINE }));
      expect(unmarked.status).toBe(403);
    } finally {
      if (exposure === undefined) delete process.env.FLUJO_EXPOSURE_MODE; else process.env.FLUJO_EXPOSURE_MODE = exposure;
    }
  });
});

describe('app names from another machine', () => {
  const app = (name: string, machineId = MACHINE, savedAs?: string) => ({
    name, transport: 'streamable', disabled: false,
    serverUrl: `http://127.0.0.1:4200/api/fleet/machines/${machineId}/mcp/github`,
    ...(savedAs ? { fleet: { savedAs } } : {}),
  });
  const shownInAppList = async () => {
    const list = await (await appListRoute(new Request('http://localhost:4200/api/mcp/servers'))).json() as Array<{ name: string; shownName?: string }>;
    return Object.fromEntries(list.map(entry => [entry.name, entry.shownName ?? entry.name]));
  };

  it('follows a renamed machine, for apps saved now and by older versions', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    jest.mocked(listLinks).mockResolvedValue([link(undefined, MACHINE, 'GPU Box', 'Rechner im Arbeitszimmer')]);
    expect(await shownInAppList()).toEqual({ 'github-gpu-box': 'github · Rechner im Arbeitszimmer' });
    store.servers = [app('github-on-gpu-box')];
    expect(await shownInAppList()).toEqual({ 'github-on-gpu-box': 'github · Rechner im Arbeitszimmer' });
  });

  it('tells two machines with one name apart, and an app the person named like one of them', async () => {
    jest.mocked(listLinks).mockResolvedValue([link(undefined, MACHINE, 'Studio PC'), link(undefined, OTHER, 'studio pc')]);
    store.servers = [app('one', MACHINE, 'one'), app('two', OTHER, 'two')];
    expect(await shownInAppList()).toEqual({ one: 'github · Studio PC (abcdef)', two: 'github · studio pc (zyxwvu)' });

    store.servers = [app('one', MACHINE, 'one'), { name: 'GitHub · Studio PC', transport: 'stdio', command: 'github', disabled: false }];
    expect(await shownInAppList()).toEqual({ one: 'github · Studio PC (abcdef)', 'GitHub · Studio PC': 'GitHub · Studio PC' });
  });

  it('shows the saved names of two apps that use the same tool of the same machine', async () => {
    store.servers = [app('github-gpu-box', MACHINE, 'github-gpu-box'), app('github-on-gpu-box')];
    expect(await shownInAppList()).toEqual({ 'github-gpu-box': 'github-gpu-box', 'github-on-gpu-box': 'github-on-gpu-box' });
  });

  it('keeps a name the person chose, even one that reads like an older automatic name', async () => {
    store.servers = [app('My GitHub', MACHINE, 'github-gpu-box'), app('github-on-my-nas')];
    expect(await shownInAppList()).toEqual({ 'My GitHub': 'My GitHub', 'github-on-my-nas': 'github-on-my-nas' });
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    expect(store.servers[0]).not.toHaveProperty('shownName');
    expect(await shownInAppList()).toHaveProperty('My GitHub', 'My GitHub');
  });

  it('still lists the apps while the links cannot be read', async () => {
    store.servers = [app('github-gpu-box', MACHINE, 'github-gpu-box')];
    jest.mocked(listLinks).mockRejectedValue(new Error('links.json cannot be read'));
    expect(await shownInAppList()).toEqual({ 'github-gpu-box': 'github-gpu-box' });
  });

  it('answers "Use here" with the name the app list shows', async () => {
    jest.mocked(listLinks).mockResolvedValue([link(undefined, MACHINE, 'Studio PC'), link(undefined, OTHER, 'Studio PC')]);
    jest.mocked(getLink).mockImplementation(async machineId => link(undefined, machineId, 'Studio PC'));
    expect(await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' })).toMatchObject({ localId: 'github-studio-pc', name: 'github · Studio PC' });
    expect(await makeUsableHere(OTHER, { kind: 'tool-server', id: 'github' })).toMatchObject({ name: 'github · Studio PC (zyxwvu)' });
  });
});

describe('relays', () => {
  async function token(): Promise<string> {
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    return store.models[0].ApiKey as string;
  }

  it('streams a chat answer from the other machine as it arrives', async () => {
    const key = await token();
    const encoder = new TextEncoder();
    let push!: (chunk: string | null) => void;
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = chunk => chunk === null ? controller.close() : controller.enqueue(encoder.encode(chunk));
      },
    });
    jest.mocked(fleetFetch).mockResolvedValue(new Response(upstream, {
      status: 200, headers: { 'content-type': 'text/event-stream', 'set-cookie': 'secret=1', 'cache-control': 'no-cache' },
    }));
    const body = JSON.stringify({ model: 'flow-Writer', stream: true, input: 'hi' });
    const response = await responsesRelay(new Request('http://x/v1/responses', {
      method: 'POST', body, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', cookie: 'mine=1' },
    }), params({ machineId: MACHINE }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('set-cookie')).toBeNull();
    const [machineId, path, init] = jest.mocked(fleetFetch).mock.calls[0];
    expect([machineId, path]).toEqual([MACHINE, '/v1/responses']);
    expect(new TextDecoder().decode(init!.body as Uint8Array)).toBe(body);
    expect(init!.headers).toEqual({ 'content-type': 'application/json' });

    const reader = response.body!.getReader();
    push('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hel"}\n\n');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('Hel');
    push('data: [DONE]\n\n');
    push(null);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('[DONE]');
    expect((await reader.read()).done).toBe(true);
  });

  it('refuses a request without this machine\'s relay token in OpenAI\'s error shape', async () => {
    const key = await token();
    const missing = await modelsRelay(new Request('http://x/v1/models'), params({ machineId: MACHINE }));
    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual({ error: expect.objectContaining({ type: 'fleet_error', code: 'NOT_USED_HERE' }), problem: expect.objectContaining({ code: 'NOT_USED_HERE' }) });
    const otherMachine = await modelsRelay(new Request('http://x/v1/models', { headers: { authorization: `Bearer ${key}` } }), params({ machineId: OTHER }));
    expect(otherMachine.status).toBe(403);
    expect(fleetFetch).not.toHaveBeenCalled();
  });

  it('passes the other side\'s failure through in its own words', async () => {
    const key = await token();
    jest.mocked(fleetFetch).mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'GPU Box is not reachable.', { detail: 'connect ECONNREFUSED' }));
    const response = await responsesRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId: MACHINE }));
    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toContain('connect ECONNREFUSED');
  });

  it('passes tool server calls with their MCP session to the other machine\'s tool proxy', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const header = ((store.servers[0].headers as Record<string, { value: string }>).Authorization).value;
    jest.mocked(fleetFetch).mockResolvedValue(new Response('{"jsonrpc":"2.0","id":1,"result":{}}', {
      status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 's-1' },
    }));
    const response = await mcpRelay(new Request('http://x', {
      method: 'POST', body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      headers: { authorization: header, 'content-type': 'application/json', 'mcp-session-id': 's-1', 'mcp-protocol-version': '2025-06-18' },
    }), params({ machineId: MACHINE, server: 'github' }));
    expect(response.headers.get('mcp-session-id')).toBe('s-1');
    const [, path, init] = jest.mocked(fleetFetch).mock.calls[0];
    expect(path).toBe('/mcp-proxy/github');
    expect(init!.headers).toMatchObject({ 'mcp-session-id': 's-1', 'mcp-protocol-version': '2025-06-18' });
    expect(init!.headers).not.toHaveProperty('authorization');

    const traversal = await mcpRelay(new Request('http://x', { method: 'POST', headers: { authorization: header } }), params({ machineId: MACHINE, server: '../api' }));
    expect(traversal.status).toBe(400);
  });
});

describe('relay keys', () => {
  const chat = (key: string) => responsesRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId: MACHINE }));
  const modelKey = () => store.models[0].ApiKey as string;
  const serverKey = () => ((store.servers[0].headers as Record<string, { value: string }>).Authorization).value.replace(/^Bearer /, '');

  beforeEach(() => {
    jest.mocked(fleetFetch).mockImplementation(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
  });

  it('retires the old key when the same model is used here again', async () => {
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    const first = modelKey();
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    expect((await chat(first)).status).toBe(403);
    expect((await chat(modelKey())).status).toBe(200);
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(1);
  });

  it('stops a key once its model is deleted here, and forgets it', async () => {
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    const key = modelKey();
    store.models = [];
    const refused = await chat(key);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.message).toContain('is gone or was changed');
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(0);
    expect(fleetFetch).not.toHaveBeenCalled();
  });

  it('stops a key once its tool server is deleted here', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const key = serverKey();
    store.servers = [];
    const refused = await mcpRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId: MACHINE, server: 'github' }));
    expect(refused.status).toBe(403);
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(0);
  });

  it('lets a tool server key reach only its own tool server, never the models', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const key = serverKey();
    const other = await mcpRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId: MACHINE, server: 'off' }));
    expect(other.status).toBe(403);
    expect((await chat(key)).status).toBe(403);
    expect(fleetFetch).not.toHaveBeenCalled();
    const own = await mcpRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId: MACHINE, server: 'github' }));
    expect(own.status).toBe(200);
  });

  const tool = (key: string, server = 'github') => mcpRelay(new Request('http://x', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }), params({ machineId: MACHINE, server }));

  it('keeps a tool server key working after the tool server is renamed here, and using it again updates that one', async () => {
    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    store.servers = store.servers.map(server => ({ ...server, name: 'github' }));
    const renamed = serverKey();
    expect((await tool(renamed)).status).toBe(200);
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(1);

    const again = await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    expect(again).toMatchObject({ localId: 'github', updated: true });
    expect(store.servers.map(server => server.name)).toEqual(['github']);
    expect((await tool(renamed)).status).toBe(403);
    expect((await tool(serverKey())).status).toBe(200);
  });

  it('keeps a model key when the models cannot be read, and says so instead of forgetting it', async () => {
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    const key = modelKey();
    store.modelsUnreadable = true;
    const failed = await chat(key);
    expect(failed.status).toBe(500);
    expect((await failed.json()).error.message).toContain('could not read its models');
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(1);
    store.modelsUnreadable = false;
    expect((await chat(key)).status).toBe(200);
  });

  it('keeps the old key working when the model or tool server could not be saved with the new one', async () => {
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    const key = modelKey();
    jest.mocked(modelService.updateModel).mockResolvedValueOnce({ success: false, error: 'The model catalog is busy' });
    await expect(makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' })).rejects.toMatchObject({ problem: expect.objectContaining({ detail: 'The model catalog is busy' }) });
    expect((await chat(key)).status).toBe(200);
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(1);

    await makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' });
    const toolKey = serverKey();
    jest.mocked(mcpService.updateServerConfig).mockResolvedValueOnce({ success: false, error: 'disk full' } as never);
    await expect(makeUsableHere(MACHINE, { kind: 'tool-server', id: 'github' })).rejects.toThrow('could not be added');
    expect((await tool(toolKey)).status).toBe(200);
    expect((store.relay as { tokens: unknown[] }).tokens).toHaveLength(2);
  });

  it('no longer accepts a key saved before keys belonged to one model or tool server', async () => {
    await makeUsableHere(MACHINE, { kind: 'agent', id: 'Writer' });
    const relay = store.relay as { tokens: Array<Record<string, unknown>> };
    relay.tokens = relay.tokens.map(({ holder: _holder, ...rest }) => rest);
    expect((await chat(modelKey())).status).toBe(403);
  });
});
