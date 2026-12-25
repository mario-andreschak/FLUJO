import { checkFleetRequest, fileFleetRequest, FleetRequestError, readFleetRequest } from '@/backend/services/factory/fleetControl';
import type { FactoryFleetsConfig } from '@/backend/services/factory/fleetsConfig';

jest.mock('@/utils/storage/backend', () => ({ loadItem: jest.fn(), saveItem: jest.fn() }));
jest.mock('@/utils/encryption', () => ({ encryptApiKey: jest.fn(), decryptApiKey: jest.fn() }));

const VIEWER = 'fleetview0123456789abcdefABCDEF_-fleetview';
const CONTROL = 'fleetcontrol0123456789abcdefABCDEF_-control';
const config: FactoryFleetsConfig = { source: 'setting', url: new URL('http://127.0.0.1:4344/v1/fleets'), viewerToken: VIEWER, controlToken: CONTROL, by: 'Mario', fleets: {} };

const code = (fn: () => unknown) => { try { fn(); } catch (error) { return (error as FleetRequestError).code; } return 'ACCEPTED'; };

test('checks each kind the way the control door does, before anything is sent', () => {
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'pause', why: ' Checking the bill ' })).toEqual({ fleet: 'velita-a', body: { kind: 'pause', why: 'Checking the bill' } });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'resume', requestId: 'flujo-abc-123' }).body).toEqual({ kind: 'resume', requestId: 'flujo-abc-123' });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'resize', machines: 300 }).body).toEqual({ kind: 'resize', machines: 300 });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'rollout', reasoningEffort: 'xhigh' }).body).toEqual({ kind: 'rollout', reasoningEffort: 'xhigh' });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'clear', machine: 'm3' }).body).toEqual({ kind: 'clear', machine: 'm3' });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'set-goal', text: 'Make the first minute say wow' }).body).toEqual({ kind: 'set-goal', text: 'Make the first minute say wow' });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'set-priority', issues: [412, 7] }).body).toEqual({ kind: 'set-priority', issues: [412, 7] });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'set-priority', issues: [] }).body).toEqual({ kind: 'set-priority', issues: [] });
  expect(checkFleetRequest({ fleet: 'velita-a', kind: 'retry-task', taskId: 'velita-412', freshTeam: true }).body).toEqual({ kind: 'retry-task', taskId: 'velita-412', freshTeam: true });

  expect(code(() => checkFleetRequest('pause'))).toBe('INVALID_JSON');
  expect(code(() => checkFleetRequest({ fleet: '../x', kind: 'resume' }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'shutdown' }))).toBe('UNKNOWN_KIND');
  // `by` is FLUJO's to set, never the browser's.
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'resume', by: 'someone else' }))).toBe('UNKNOWN_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'resize', machines: 2, bundlePath: '/tmp/x.tgz' }))).toBe('UNKNOWN_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'pause' }))).toBe('MISSING_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'pause', why: ' ' }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'pause', why: 'x'.repeat(301) }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'resize', machines: 0 }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'resize', machines: 1.5 }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'rollout' }))).toBe('MISSING_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'rollout', endpoints: ['http://plain.example/v1'] }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'clear', machine: 'all' }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'set-priority', issues: [7, 7] }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'set-priority', issues: ['7'] }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'retry-task', taskId: 'velita-1', freshTeam: 'yes' }))).toBe('INVALID_FIELD');
  expect(code(() => checkFleetRequest({ fleet: 'velita-a', kind: 'resume', requestId: 'UPPER CASE' }))).toBe('INVALID_FIELD');
});

test('files a request with the control token and FLUJO\'s name, and reads its progress', async () => {
  const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return Response.json({ fleetId: 'velita-a', request: { id: 'req-1', kind: 'pause', by: 'Mario', requestedAt: '2026-12-14T13:12:00.000Z', status: 'waiting', text: 'Filed.' } }, { status: 202 });
    }
    return Response.json({ request: { id: 'req-1', kind: 'pause', by: 'Mario', status: 'done', text: 'Paused: every machine is stopped.' } });
  }) as unknown as jest.Mock;
  const filed = await fileFleetRequest(config, checkFleetRequest({ fleet: 'velita-a', kind: 'pause', why: 'Checking the bill' }), fetcher as unknown as typeof fetch);
  expect(filed).toEqual({ id: 'req-1', kind: 'pause', by: 'Mario', requestedAt: '2026-12-14T13:12:00.000Z', status: 'waiting', text: 'Filed.' });
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe('http://127.0.0.1:4344/v1/fleets/velita-a/requests');
  expect(init.headers).toMatchObject({ Authorization: `Bearer ${CONTROL}`, 'Content-Type': 'application/json' });
  expect(init.redirect).toBe('error');
  expect(JSON.parse(init.body)).toEqual({ kind: 'pause', why: 'Checking the bill', by: 'Mario' });
  const progress = await readFleetRequest(config, 'velita-a', 'req-1', fetcher as unknown as typeof fetch);
  expect(progress.status).toBe('done');
  expect(fetcher.mock.calls[1][0]).toBe('http://127.0.0.1:4344/v1/fleets/velita-a/requests/req-1');
});

test('passes on the door\'s refusal in plain words, and says when it cannot change anything', async () => {
  const refuse = jest.fn(async () => Response.json({ error: { code: 'INVALID_FIELD', message: 'reasoningEffort: the model offers high, xhigh.' } }, { status: 400 })) as unknown as typeof fetch;
  const request = checkFleetRequest({ fleet: 'velita-a', kind: 'rollout', reasoningEffort: 'max' });
  await expect(fileFleetRequest(config, request, refuse)).rejects.toMatchObject({ status: 400, code: 'INVALID_FIELD', message: 'reasoningEffort: the model offers high, xhigh.' });
  // A wrong token on the server is FLUJO's problem, not the browser's sign-in: 502, never 401/403.
  const forbidden = jest.fn(async () => Response.json({ error: { code: 'CONTROL_TOKEN_REQUIRED', message: 'Control token required.' } }, { status: 403 })) as unknown as typeof fetch;
  await expect(fileFleetRequest(config, request, forbidden)).rejects.toMatchObject({ status: 502, code: 'CONTROL_TOKEN_REQUIRED' });
  const down = jest.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await expect(fileFleetRequest(config, request, down)).rejects.toMatchObject({ status: 502, code: 'FACTORY_UNAVAILABLE' });
  const never = jest.fn() as unknown as typeof fetch;
  await expect(fileFleetRequest({ ...config, controlToken: null }, request, never)).rejects.toMatchObject({ status: 409, code: 'CONTROL_TOKEN_MISSING' });
  await expect(fileFleetRequest(null, request, never)).rejects.toMatchObject({ status: 503, code: 'FACTORY_NOT_CONFIGURED' });
  await expect(readFleetRequest(config, 'velita-a', '../../x', never)).rejects.toMatchObject({ status: 400 });
  expect(never).not.toHaveBeenCalled();
});
