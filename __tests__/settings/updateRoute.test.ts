import { NextResponse } from 'next/server';
import { RenewalFailure } from '@/backend/services/newVersions/programs';
import { makeLocalRequest } from '../utils/localRequest';

const mockService = {
  versionNews: jest.fn(async () => ({ currentVersion: '1.0.0' })),
  lookForNewest: jest.fn(async () => undefined),
  renew: jest.fn(async () => undefined),
  stopFetching: jest.fn(async () => undefined),
  sayLater: jest.fn(async () => undefined),
  goBack: jest.fn(async () => undefined),
  sayNew: jest.fn(async () => undefined),
};
jest.mock('@/backend/services/newVersions', () => new Proxy({}, { get: (_, name: keyof typeof mockService) => mockService[name] }));
const mockUnlocked = jest.fn(async (): Promise<Response | null> => null);
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: () => mockUnlocked() }));

let GET: typeof import('@/app/api/update/route').GET;
let POST: typeof import('@/app/api/update/route').POST;
beforeAll(async () => { ({ GET, POST } = await import('@/app/api/update/route')); });

const act = (body: object) => POST(makeLocalRequest({ body }) as never);

afterEach(() => jest.clearAllMocks());

it('says what is known without looking or changing anything', async () => {
  const answer = await GET(makeLocalRequest() as never);
  expect(await answer.json()).toEqual({ currentVersion: '1.0.0' });
  expect(mockService.lookForNewest).not.toHaveBeenCalled();
});

it.each([
  ['look', 'lookForNewest'], ['renew', 'renew'], ['stop', 'stopFetching'], ['later', 'sayLater'], ['back', 'goBack'],
] as const)('%s does its one thing and answers with the news after it', async (action, does) => {
  const answer = await act({ action });
  expect(await answer.json()).toEqual({ currentVersion: '1.0.0' });
  expect(mockService[does]).toHaveBeenCalledTimes(1);
  expect(Object.values(mockService).reduce((count, { mock }) => count + mock.calls.length, 0)).toBe(2);
});

it('turns the daily look on only when it is asked to', async () => {
  await act({ action: 'say', on: true });
  await act({ action: 'say' });
  expect(mockService.sayNew.mock.calls).toEqual([[true], [false]]);
});

it('says why it could not look now', async () => {
  mockService.lookForNewest.mockRejectedValueOnce(new RenewalFailure('offline', 'ENOTFOUND'));
  const answer = await act({ action: 'look' });
  expect(answer.status).toBe(503);
  expect(await answer.json()).toEqual({ error: 'ENOTFOUND', code: 'offline' });
});

it('refuses what it does not know, other websites and a locked FLUJO, without doing anything', async () => {
  expect((await act({ action: 'apply' })).status).toBe(400);
  expect((await act({ action: 'constructor' })).status).toBe(400);
  expect((await POST(makeLocalRequest({ body: { action: 'renew' }, origin: 'https://evil.example' }) as never)).status).toBe(403);
  mockUnlocked.mockResolvedValueOnce(NextResponse.json({}, { status: 423 }));
  expect((await act({ action: 'renew' })).status).toBe(423);
  expect(mockService.renew).not.toHaveBeenCalled();
});
