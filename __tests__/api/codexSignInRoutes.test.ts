/** The routes that sign Codex on this computer in to ChatGPT: for whom they work, and what they answer. */
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn() }));
jest.mock('@/backend/execution/extensions', () => ({ hasExecutionExtensionContext: jest.fn() }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayStartHostProgram: jest.fn(), mayUseComputerSignIn: jest.fn() }));
jest.mock('@/backend/services/model/adapters/codexSignIn', () => ({
  startChatGptSignIn: jest.fn(), chatGptSignInNow: jest.fn(), leaveChatGptSignIn: jest.fn(),
}));

import { NextResponse } from 'next/server';
import { DELETE, GET } from '@/app/api/model/codex/sign-in/[id]/route';
import { POST } from '@/app/api/model/codex/sign-in/route';
import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { mayStartHostProgram, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { routeCapabilityFor } from '@/backend/services/accounts/routeCapabilities';
import { chatGptSignInNow, leaveChatGptSignIn, startChatGptSignIn } from '@/backend/services/model/adapters/codexSignIn';
import { assertUnlocked } from '@/utils/encryption/lockGate';

const ID = '3f0b8c1e-7d2a-4c55-9b61-0d6a4e8f2c17';
const URL_OF_ALL = 'http://127.0.0.1:4300/api/model/codex/sign-in';
const waiting = { state: 'waiting' as const, way: 'browser' as const, address: 'https://auth.openai.com/oauth/authorize' };

type Handler = (request: Request, context?: { params: Promise<{ id: string }> }) => Promise<Response>;
const start = (body: unknown = { way: 'browser' }) =>
  (POST as unknown as Handler)(new Request(URL_OF_ALL, { method: 'POST', body: JSON.stringify(body) }));
const one = (handler: unknown) => (handler as Handler)(new Request(`${URL_OF_ALL}/${ID}`), { params: Promise.resolve({ id: ID }) });
const everyRoute = () => [start(), one(GET), one(DELETE)];

beforeEach(() => {
  jest.mocked(assertUnlocked).mockReset().mockResolvedValue(null);
  jest.mocked(hasExecutionExtensionContext).mockReset().mockReturnValue(false);
  jest.mocked(mayStartHostProgram).mockReset().mockResolvedValue(true);
  jest.mocked(mayUseComputerSignIn).mockReset().mockResolvedValue(true);
  jest.mocked(startChatGptSignIn).mockReset().mockResolvedValue({ id: ID, now: waiting });
  jest.mocked(chatGptSignInNow).mockReset().mockReturnValue(waiting);
  jest.mocked(leaveChatGptSignIn).mockReset().mockResolvedValue(undefined);
  Reflect.deleteProperty(process.env, 'FLUJO_HOSTED_CUSTOMER');
});
afterAll(() => { Reflect.deleteProperty(process.env, 'FLUJO_HOSTED_CUSTOMER'); });

const nothingHappened = () => {
  expect(startChatGptSignIn).not.toHaveBeenCalled();
  expect(chatGptSignInNow).not.toHaveBeenCalled();
  expect(leaveChatGptSignIn).not.toHaveBeenCalled();
};

it('starts, tells how far it is and ends, and nobody on the way keeps the answer', async () => {
  const [started, now, left] = await Promise.all(everyRoute());
  expect(await started.json()).toEqual({ id: ID, now: waiting });
  expect(await now.json()).toEqual(waiting);
  expect(await left.json()).toEqual({ left: true });
  expect(startChatGptSignIn).toHaveBeenCalledWith('browser');
  expect(leaveChatGptSignIn).toHaveBeenCalledWith(ID);
  for (const answer of [started, now, left]) expect(answer.headers.get('cache-control')).toBe('private, no-store');
});

it('ends what it started for a window that is closed by then', async () => {
  const gone = new AbortController();
  jest.mocked(startChatGptSignIn).mockImplementation(async () => {
    gone.abort();
    return { id: ID, now: waiting };
  });
  await (POST as unknown as Handler)(new Request(URL_OF_ALL, { method: 'POST', body: JSON.stringify({ way: 'code' }), signal: gone.signal }));
  expect(leaveChatGptSignIn).toHaveBeenCalledWith(ID);
});

it('knows two ways only', async () => {
  expect((await start({ way: 'token' })).status).toBe(400);
  expect((await start({})).status).toBe(400);
  nothingHappened();
});

it.each([
  ['a hosted FLUJO', () => { process.env.FLUJO_HOSTED_CUSTOMER = '1'; }],
  ['somebody who may not start programs here', () => { jest.mocked(mayStartHostProgram).mockResolvedValue(false); }],
  ['somebody who may not use the sign-in of this computer', () => { jest.mocked(mayUseComputerSignIn).mockResolvedValue(false); }],
  ['automatic work', () => { jest.mocked(hasExecutionExtensionContext).mockReturnValue(true); }],
])('refuses %s', async (_who, arrange) => {
  arrange();
  for (const answer of await Promise.all(everyRoute())) expect(answer.status).toBe(403);
  nothingHappened();
});

it('waits for the password of FLUJO', async () => {
  jest.mocked(assertUnlocked).mockImplementation(async () => NextResponse.json({ error: 'encryption_locked' }, { status: 423 }));
  for (const answer of await Promise.all(everyRoute())) expect(answer.status).toBe(423);
  nothingHappened();
});

it('needs access to the computer when several people use FLUJO', () => {
  expect(routeCapabilityFor('/api/model/codex/sign-in', 'POST')?.kind).toBe('host');
  expect(routeCapabilityFor(`/api/model/codex/sign-in/${ID}`, 'GET')?.kind).toBe('host');
  expect(routeCapabilityFor(`/api/model/codex/sign-in/${ID}`, 'DELETE')?.kind).toBe('host');
});
