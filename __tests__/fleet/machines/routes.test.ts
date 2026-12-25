const mockSaveAccount = jest.fn();
const mockListAccounts = jest.fn();
const mockDeleteAccount = jest.fn();
const mockCheckAccount = jest.fn();
const mockOffer = jest.fn();
const mockImport = jest.fn();
const mockCreate = jest.fn();
const mockInfo = jest.fn();
const mockAction = jest.fn();
const mockStartPower = jest.fn();
const mockUnlink = jest.fn();
const mockForget = jest.fn();
const mockForgetFailed = jest.fn();

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/power', () => ({ startFleetPower: () => mockStartPower() }));
jest.mock('@/backend/services/fleet/accounts', () => ({
  saveAccount: (...args: unknown[]) => mockSaveAccount(...args),
  accountViewsKeptFresh: () => mockListAccounts(),
  deleteAccount: (...args: unknown[]) => mockDeleteAccount(...args),
  checkAccount: (...args: unknown[]) => mockCheckAccount(...args),
  modalProfileOffer: () => mockOffer(),
  importModalProfile: () => mockImport(),
}));
jest.mock('@/backend/services/fleet/machines', () => ({
  createCloudMachine: (...args: unknown[]) => mockCreate(...args),
  machinesInfo: () => mockInfo(),
  machineAction: (...args: unknown[]) => mockAction(...args),
  startMachineAction: (...args: unknown[]) => mockAction(...args),
  forgetFailedAction: (...args: unknown[]) => mockForgetFailed(...args),
}));

jest.mock('@/backend/services/fleet/links', () => ({ unlink: (...args: unknown[]) => mockUnlink(...args) }));
jest.mock('@/backend/services/fleet/overview', () => ({ forgetFleetDescriptions: (...args: unknown[]) => mockForget(...args) }));

import * as accountsRoute from '@/app/api/fleet/accounts/route';
import * as accountRoute from '@/app/api/fleet/accounts/[accountId]/route';
import * as checkRoute from '@/app/api/fleet/accounts/[accountId]/check/route';
import * as modalRoute from '@/app/api/fleet/accounts/modal-profile/route';
import * as machinesRoute from '@/app/api/fleet/machines/route';
import * as actionsRoute from '@/app/api/fleet/machines/[machineId]/actions/route';
import * as severalRoute from '@/app/api/fleet/machines/actions/route';
import { FleetError } from '@/backend/services/fleet/errors';

const own = { host: '127.0.0.1:4200', 'content-type': 'application/json', 'x-flujo-owner-action': '1', 'sec-fetch-site': 'same-origin' };
const send = (url: string, method: string, headers: Record<string, string>, body?: unknown) =>
  new Request(`http://127.0.0.1:4200${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const [HOME, STUDIO, CLOUD] = ['h', 's', 'c'].map((letter) => `m_${letter.repeat(26)}`);
const params = <T>(value: T) => ({ params: Promise.resolve(value) });

const saved = { ...process.env };
beforeEach(() => {
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  for (const mock of [mockSaveAccount, mockListAccounts, mockDeleteAccount, mockCheckAccount, mockOffer, mockImport, mockCreate, mockInfo, mockAction, mockStartPower, mockUnlink, mockForget, mockForgetFailed]) mock.mockReset();
});
afterEach(() => { process.env = { ...saved }; });

test('the owner\'s page links an account; a refusal answers with the provider\'s problem and status', async () => {
  mockSaveAccount.mockResolvedValueOnce({ accountId: 'acct_1', provider: 'runpod', label: 'RunPod', status: 'linked' });
  const ok = await accountsRoute.POST(send('/api/fleet/accounts', 'POST', own, { provider: 'runpod', secret: { apiKey: 'k' } }));
  expect(ok.status).toBe(201);
  expect(await ok.json()).toEqual({ account: { accountId: 'acct_1', provider: 'runpod', label: 'RunPod', status: 'linked' } });
  expect(mockStartPower).toHaveBeenCalled();

  mockSaveAccount.mockRejectedValueOnce(FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.', { detail: 'Subject token is invalid or expired (HTTP 401)' }));
  const refused = await accountsRoute.POST(send('/api/fleet/accounts', 'POST', own, { provider: 'runpod', secret: { apiKey: 'bad' } }));
  expect(refused.status).toBe(401);
  expect(await refused.json()).toMatchObject({ error: { code: 'PROVIDER_AUTH_REJECTED', detail: 'Subject token is invalid or expired (HTTP 401)' } });
});

test('another site or a request without the owner\'s marks changes nothing', async () => {
  for (const headers of [{ ...own, 'sec-fetch-site': 'cross-site' }, { ...own, 'x-flujo-owner-action': '0' }, { ...own, host: 'flujo.example.com' }]) {
    expect((await accountsRoute.POST(send('/api/fleet/accounts', 'POST', headers, { provider: 'runpod', secret: {} }))).status).toBe(403);
    expect((await machinesRoute.POST(send('/api/fleet/machines', 'POST', headers, {}))).status).toBe(403);
    expect((await accountRoute.DELETE(send('/api/fleet/accounts/acct_1', 'DELETE', headers), params({ accountId: 'acct_1' }))).status).toBe(403);
    expect((await actionsRoute.POST(send('/api/fleet/machines/m1/actions', 'POST', headers, { action: 'delete' }), params({ machineId: 'm1' }))).status).toBe(403);
    expect((await actionsRoute.DELETE(send('/api/fleet/machines/m1/actions', 'DELETE', headers), params({ machineId: 'm1' }))).status).toBe(403);
    expect((await severalRoute.POST(send('/api/fleet/machines/actions', 'POST', headers, { action: 'disconnect', machineIds: [HOME] }))).status).toBe(403);
    expect((await modalRoute.POST(send('/api/fleet/accounts/modal-profile', 'POST', headers, {}))).status).toBe(403);
  }
  expect(mockSaveAccount).not.toHaveBeenCalled();
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockDeleteAccount).not.toHaveBeenCalled();
  expect(mockAction).not.toHaveBeenCalled();
  expect(mockForgetFailed).not.toHaveBeenCalled();
  expect(mockUnlink).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
});

test('reading accounts, sizes and the Modal offer works on this machine only', async () => {
  mockListAccounts.mockResolvedValue([]);
  mockInfo.mockResolvedValue({ creations: [], sizes: { docker: [], modal: [], runpod: [], fly: [] } });
  mockOffer.mockResolvedValue({ available: true, workspace: 'flujo-app', source: 'profile', profile: 'flujo-app' });
  expect(await (await accountsRoute.GET(send('/api/fleet/accounts', 'GET', { host: '127.0.0.1:4200' }))).json()).toEqual({ accounts: [] });
  expect((await machinesRoute.GET(send('/api/fleet/machines', 'GET', { host: '127.0.0.1:4200' }))).status).toBe(200);
  expect(await (await modalRoute.GET(send('/api/fleet/accounts/modal-profile', 'GET', { host: '127.0.0.1:4200' }))).json()).toMatchObject({ workspace: 'flujo-app' });
  expect((await accountsRoute.GET(send('/api/fleet/accounts', 'GET', { host: 'flujo.example.com' }))).status).toBe(403);
});

test('making a machine answers 202 with the creation id at once', async () => {
  mockCreate.mockResolvedValue({ creationId: 'create_1' });
  const answer = await machinesRoute.POST(send('/api/fleet/machines', 'POST', own, { provider: 'modal', accountId: 'a', name: 'n', size: { cpus: 2, memoryGb: 2, diskGb: 20 }, power: 'always-on' }));
  expect(answer.status).toBe(202);
  expect(await answer.json()).toEqual({ creationId: 'create_1' });
});

test('deleting an account that is gone answers 409 with the words of the service', async () => {
  mockDeleteAccount.mockRejectedValue(FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not connected here.'));
  const answer = await accountRoute.DELETE(send('/api/fleet/accounts/acct_1', 'DELETE', own), params({ accountId: 'acct_1' }));
  expect(answer.status).toBe(409);
  expect((await answer.json()).error.message).toContain('not connected here');
});

test('checking an account and acting on a machine pass the ids from the path', async () => {
  mockCheckAccount.mockResolvedValue({ accountId: 'acct_1', status: 'linked' });
  mockAction.mockResolvedValue({ machineId: 'm1', state: 'sleeping' });
  expect((await checkRoute.POST(send('/api/fleet/accounts/acct_1/check', 'POST', own, {}), params({ accountId: 'acct_1' }))).status).toBe(200);
  expect(mockCheckAccount).toHaveBeenCalledWith('acct_1');
  const answer = await actionsRoute.POST(send('/api/fleet/machines/m1/actions', 'POST', own, { action: 'sleep' }), params({ machineId: 'm1' }));
  expect(await answer.json()).toEqual({ machineId: 'm1', state: 'sleeping' });
  expect(mockAction).toHaveBeenCalledWith('m1', { action: 'sleep' });
  expect((await actionsRoute.DELETE(send('/api/fleet/machines/m1/actions', 'DELETE', own), params({ machineId: 'm1' }))).status).toBe(204);
  expect(mockForgetFailed).toHaveBeenCalledWith('m1');
});

describe('one action for several machines', () => {
  const act = (body: unknown) => severalRoute.POST(send('/api/fleet/machines/actions', 'POST', own, body));

  test('is told to each of them at the same time, and one that cannot does not stop the others', async () => {
    const waiting: Array<() => void> = [];
    mockAction.mockImplementation(async (machineId: string) => {
      await new Promise<void>((resolve) => { waiting.push(resolve); if (waiting.length === 3) waiting.forEach((go) => go()); });
      if (machineId === STUDIO) throw FleetError.of('PROVIDER_UNAVAILABLE', 'Fly.io did not answer.');
      return { machineId, state: 'sleeping' };
    });
    const answer = await act({ action: 'sleep', machineIds: [HOME, STUDIO, CLOUD, HOME] });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ results: [
      { machineId: HOME },
      { machineId: STUDIO, problem: expect.objectContaining({ code: 'PROVIDER_UNAVAILABLE', message: 'Fly.io did not answer.' }) },
      { machineId: CLOUD },
    ] });
    expect(mockAction.mock.calls).toEqual([HOME, STUDIO, CLOUD].map((machineId) => [machineId, { action: 'sleep' }]));
  });

  test('disconnects them, which forgets what they told', async () => {
    expect(await (await act({ action: 'disconnect', machineIds: [HOME, CLOUD] })).json()).toEqual({ results: [{ machineId: HOME }, { machineId: CLOUD }] });
    expect(mockUnlink.mock.calls).toEqual([[HOME], [CLOUD]]);
    expect(mockForget.mock.calls).toEqual([[HOME], [CLOUD]]);
    expect(mockAction).not.toHaveBeenCalled();
  });

  test.each([
    [{ action: 'sleep', machineIds: [] }], [{ action: 'sleep' }], [{ action: 'sleep', machineIds: ['../x'] }], [{ action: 'delete', machineIds: [HOME] }], [null],
  ])('%j is not understood and changes nothing', async (body) => {
    expect((await act(body)).status).toBe(400);
    expect(mockAction).not.toHaveBeenCalled();
    expect(mockUnlink).not.toHaveBeenCalled();
  });
});
