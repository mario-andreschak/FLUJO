const fileRequest = jest.fn();
const readRequest = jest.fn();
const saveSettings = jest.fn();
const readSettings = jest.fn();
const resolveConfig = jest.fn(async () => ({ controlToken: 'x' }));

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/factory/fleetsConfig', () => {
  class FleetSettingsError extends Error { constructor(readonly field: string, message: string) { super(message); } }
  return { FleetSettingsError, readFleetSettings: () => readSettings(), resolveFleetsConfig: () => resolveConfig(), saveFleetSettings: (input: unknown) => saveSettings(input) };
});
jest.mock('@/backend/services/factory/fleetControl', () => {
  const actual = jest.requireActual('@/backend/services/factory/fleetControl');
  return { ...actual, fileFleetRequest: (...args: unknown[]) => fileRequest(...args), readFleetRequest: (...args: unknown[]) => readRequest(...args) };
});
jest.mock('@/backend/services/factory/fleetsSnapshot', () => ({}));

import { GET, POST, PUT } from '@/app/api/factory-observatory/fleets/route';

/**
 * The real owner-only rules (assertOwnerWriteRequest / assertLocalRequest), not mocks: a refused change never reaches
 * the fleet server or the setting. The rule itself in every detail: __tests__/utils/http/ownerWrite.test.ts.
 */
const GATE = 'gate-0123456789abcdefghijklmnopqrstuvwxyz';
const gate = { host: 'localhost:4200', origin: 'http://localhost:4200', 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https', 'x-flujo-owner-gate': GATE };
const own = { 'content-type': 'application/json', 'x-flujo-owner-action': '1', 'sec-fetch-site': 'same-origin' };
const send = (method: string, headers: Record<string, string>, body: unknown) =>
  new Request('http://localhost:4200/api/factory-observatory/fleets', { method, headers, body: JSON.stringify(body) });

const saved = { ...process.env };
beforeEach(() => {
  process.env.FLUJO_OWNER_GATE_TOKEN = GATE; process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  fileRequest.mockReset().mockResolvedValue({ id: 'req-1', kind: 'pause', by: 'Mario', requestedAt: null, status: 'waiting', text: '' });
  saveSettings.mockReset().mockResolvedValue({ source: 'setting' });
});
afterEach(() => { process.env = { ...saved }; });

test('the owner\'s page files a change through the gate; FLUJO checks it first', async () => {
  const answer = await POST(send('POST', { ...gate, ...own }, { fleet: 'velita-a', kind: 'pause', why: 'Checking the bill' }));
  expect(answer.status).toBe(202);
  expect(await answer.json()).toMatchObject({ fleet: 'velita-a', request: { id: 'req-1', status: 'waiting' } });
  expect(fileRequest.mock.calls[0][1]).toEqual({ fleet: 'velita-a', body: { kind: 'pause', why: 'Checking the bill' } });
  const wrong = await POST(send('POST', { ...gate, ...own }, { fleet: 'velita-a', kind: 'pause', by: 'evil' }));
  expect(wrong.status).toBe(400);
  expect((await wrong.json()).error.code).toBe('UNKNOWN_FIELD');
  expect(fileRequest).toHaveBeenCalledTimes(1);
});

test('another site using the owner\'s sign-in changes nothing', async () => {
  for (const headers of [{ ...gate, ...own, 'sec-fetch-site': 'cross-site' }, { ...gate, 'content-type': 'text/plain', 'sec-fetch-site': 'cross-site' },
    { ...gate, ...own, 'x-flujo-owner-gate': 'wrong' }, { ...own, host: 'flujo.example.com' }]) {
    expect((await POST(send('POST', headers, { fleet: 'velita-a', kind: 'resume' }))).status).toBe(403);
    expect((await PUT(send('PUT', headers, { url: 'https://evil.example/v1/fleets', viewerToken: 'x'.repeat(40) }))).status).toBe(403);
  }
  expect(fileRequest).not.toHaveBeenCalled();
  expect(saveSettings).not.toHaveBeenCalled();
});

test('reading the settings and a request\'s progress follows the view\'s own rule', async () => {
  readSettings.mockResolvedValue({ source: 'setting', hasViewerToken: true });
  const ok = await GET(new Request('http://localhost:4200/api/factory-observatory/fleets?settings', { headers: gate }));
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ source: 'setting', hasViewerToken: true });
  const outside = await GET(new Request('http://localhost:4200/api/factory-observatory/fleets?settings', { headers: { host: 'flujo.example.com' } }));
  expect(outside.status).toBe(403);
});
