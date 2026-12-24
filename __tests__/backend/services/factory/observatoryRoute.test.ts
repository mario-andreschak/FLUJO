const localGuard = jest.fn();
const readSnapshot = jest.fn();
const configured = jest.fn();
const chatTeams = jest.fn(async (): Promise<unknown[]> => []);
const readFleets = jest.fn();
const fleetsConfigured = jest.fn(() => false);

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (request: Request, options: unknown) => localGuard(request, options),
}));
jest.mock('@/backend/services/factory/observatorySnapshot', () => ({
  readFactoryObservatorySnapshot: () => readSnapshot(),
  factoryObservatoryConfigured: () => configured(),
}));
const fleetsConfig = jest.fn(async (): Promise<unknown> => null);
jest.mock('@/backend/services/factory/fleetsSnapshot', () => ({
  readFactoryFleets: (config: unknown) => readFleets(config),
}));
jest.mock('@/backend/services/factory/fleetsConfig', () => ({
  fleetsConfigured: async () => fleetsConfigured(),
  resolveFleetsConfig: () => fleetsConfig(),
}));
const storedModels = jest.fn(async () => ({ models: [] as unknown[], healed: 0 }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: () => storedModels() }));
jest.mock('@/backend/services/ultrateam/teamStore', () => ({ ultrateamIndex: async () => ({ size: (await chatTeams()).length }) }));

import { GET } from '@/app/api/factory-observatory/route';

const request = new Request('http://127.0.0.1/api/factory-observatory', { headers: { host: '127.0.0.1' } });

beforeEach(() => {
  localGuard.mockReset().mockReturnValue(null);
  readSnapshot.mockReset();
});

test('requires strict loopback (or the owner gate proof) before reading FACTORY', async () => {
  localGuard.mockReturnValue(new Response('Forbidden', { status: 403 }));
  const response = await GET(request);
  expect(response.status).toBe(403);
  expect(localGuard).toHaveBeenCalledWith(request, { strictLoopback: true, ownerGate: true });
  expect(readSnapshot).not.toHaveBeenCalled();
  const fleets = new Request('http://127.0.0.1/api/factory-observatory?fleets', { headers: { host: '127.0.0.1' } });
  expect((await GET(fleets)).status).toBe(403);
  expect(readFleets).not.toHaveBeenCalled();
});

test('?fleets returns the swarm fleets, or says why not', async () => {
  const fleets = new Request('http://127.0.0.1/api/factory-observatory?fleets', { headers: { host: '127.0.0.1' } });
  readFleets.mockResolvedValueOnce({ observedAt: 'now', fleets: [{ fleetId: 'velita-a' }] });
  const answer = await GET(fleets);
  expect(answer.status).toBe(200);
  expect(answer.headers.get('cache-control')).toBe('no-store');
  expect(await answer.json()).toEqual({ observedAt: 'now', fleets: [{ fleetId: 'velita-a' }] });
  readFleets.mockRejectedValueOnce(new Error('FACTORY_NOT_CONFIGURED'));
  expect(await (await GET(fleets)).json()).toEqual({ error: 'FACTORY_NOT_CONFIGURED' });
  readFleets.mockRejectedValueOnce(new Error('FACTORY_SOURCE_UNAVAILABLE'));
  const down = await GET(fleets);
  expect(down.status).toBe(503);
  expect(await down.json()).toEqual({ error: 'FACTORY_UNAVAILABLE' });
  expect(readSnapshot).not.toHaveBeenCalled();
});

test('returns explicit unavailable state and never includes the bearer', async () => {
  readSnapshot.mockRejectedValueOnce(new Error('FACTORY_NOT_CONFIGURED'));
  const unavailable = await GET(request);
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ error: 'FACTORY_NOT_CONFIGURED' });
  readSnapshot.mockResolvedValueOnce({ factoryId: 'world-swarm', cells: [{ id: 'root' }], revision: 3 });
  const available = await GET(request);
  expect(available.status).toBe(200);
  expect(available.headers.get('cache-control')).toBe('no-store');
  expect(await available.json()).toEqual({ factoryId: 'world-swarm', cells: [{ id: 'root' }], revision: 3 });
});

test('says whether FACTORY is set up without reaching it, so Waves can hide the FACTORY view (#1569)', async () => {
  const status = new Request('http://127.0.0.1/api/factory-observatory?status', { headers: { host: '127.0.0.1' } });
  for (const value of [false, true]) {
    configured.mockReturnValueOnce(value);
    const response = await GET(status);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ configured: value, chatTeams: 0, fleets: false });
  }
  expect(readSnapshot).not.toHaveBeenCalled();
});

test('counts the chat teams of the workspace, which show in the FACTORY view without the settings (#1706)', async () => {
  const status = new Request('http://127.0.0.1/api/factory-observatory?status', { headers: { host: '127.0.0.1' } });
  configured.mockReturnValueOnce(false);
  chatTeams.mockResolvedValueOnce([{ teamId: 'a' }, { teamId: 'b' }]);
  expect(await (await GET(status)).json()).toEqual({ configured: false, chatTeams: 2, fleets: false });
  configured.mockReturnValueOnce(false);
  chatTeams.mockRejectedValueOnce(new Error('EBUSY'));
  expect(await (await GET(status)).json()).toEqual({ configured: false, chatTeams: 0, fleets: false });
  fleetsConfigured.mockReturnValueOnce(true);
  configured.mockReturnValueOnce(false);
  expect(await (await GET(status)).json()).toEqual({ configured: false, chatTeams: 0, fleets: true });
});

test('?fleets names each fleet\'s FLUJO model list and repository from the fleet setting', async () => {
  const fleets = new Request('http://127.0.0.1/api/factory-observatory?fleets', { headers: { host: '127.0.0.1' } });
  fleetsConfig.mockResolvedValueOnce({ fleets: { 'velita-a': { policy: 'policy/velita-swarm', repo: 'flujo-app/velita' }, 'velita-b': { policy: 'policy/gone' } } });
  storedModels.mockResolvedValueOnce({ healed: 0, models: [
    { id: 'p1', name: 'policy/velita-swarm', fallbackPolicy: { modelIds: ['m1', 'm2'] } },
    { id: 'm1', name: 'qwen4', displayName: 'Qwen4 RunPod pool' }, { id: 'm2', name: 'glm' },
  ] });
  readFleets.mockResolvedValueOnce({ observedAt: 'now', control: false, by: null, fleets: [{ fleetId: 'velita-a' }, { fleetId: 'velita-b' }, { fleetId: 'other' }] });
  const body = await (await GET(fleets)).json();
  expect(body.fleets).toEqual([
    { fleetId: 'velita-a', repo: 'flujo-app/velita', modelPolicy: { name: 'policy/velita-swarm', modelId: 'p1', members: ['Qwen4 RunPod pool', 'glm'] } },
    { fleetId: 'velita-b', modelPolicy: { name: 'policy/gone', modelId: null, members: [] } },
    { fleetId: 'other' },
  ]);
});
