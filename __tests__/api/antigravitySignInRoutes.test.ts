/**
 * The routes that sign Antigravity on this computer in to Google and out
 * again (#1478): answers are private and never cached, only FLUJO's fixed
 * texts leave them, and they need an unlocked FLUJO, the person's own
 * request (not automatic work) and host access.
 */
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn() }));
jest.mock('@/backend/execution/extensions', () => ({ hasExecutionExtensionContext: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpSignIn', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpSignIn'),
  startAntigravitySignIn: jest.fn(),
  finishAntigravitySignIn: jest.fn(),
  cancelAntigravitySignIn: jest.fn(),
  signOutAntigravity: jest.fn(),
}));

import { NextResponse } from 'next/server';
import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import { routeCapabilityFor } from '@/backend/services/accounts/routeCapabilities';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import {
  AntigravitySignInFlowError,
  cancelAntigravitySignIn,
  finishAntigravitySignIn,
  signOutAntigravity,
  startAntigravitySignIn,
} from '@/backend/services/model/adapters/antigravityAcpSignIn';
import { AntigravitySignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { POST as startRoute } from '@/app/api/model/antigravity/sign-in/route';
import { DELETE as cancelRoute, POST as finishRoute } from '@/app/api/model/antigravity/sign-in/[attemptId]/route';
import { POST as signOutRoute } from '@/app/api/model/antigravity/sign-out/route';

const BASE = 'http://127.0.0.1:4300/api/model/antigravity';
const ATTEMPT = '3f0b8c1e-7d2a-4c55-9b61-0d6a4e8f2c17';
const LINK = 'https://accounts.google.com/o/oauth2/auth?state=s&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code';

type Handler = (request: Request, context?: { params: Promise<{ attemptId: string }> }) => Promise<Response>;
const call = (handler: unknown, request: Request, attemptId = ATTEMPT) =>
  (handler as Handler)(request, { params: Promise.resolve({ attemptId }) });
const post = (url: string, body?: string) => new Request(url, { method: 'POST', body, headers: { 'content-type': 'application/json' } });

async function reply(response: Response): Promise<{ status: number; body: unknown; cache: string | null }> {
  return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
}

beforeEach(() => {
  jest.mocked(assertUnlocked).mockReset().mockResolvedValue(null);
  jest.mocked(hasExecutionExtensionContext).mockReset().mockReturnValue(false);
  jest.mocked(startAntigravitySignIn).mockReset().mockResolvedValue({ state: 'link', attemptId: ATTEMPT, url: LINK, mode: 'code', expiresInMs: 300_000 });
  jest.mocked(finishAntigravitySignIn).mockReset().mockResolvedValue({ state: 'signed_in' });
  jest.mocked(cancelAntigravitySignIn).mockReset().mockResolvedValue({ state: 'cancelled' });
  jest.mocked(signOutAntigravity).mockReset().mockResolvedValue({ state: 'signed_out' });
});

describe('POST /api/model/antigravity/sign-in', () => {
  it('answers with the checked Google link, privately and uncached', async () => {
    const request = post(`${BASE}/sign-in`, '{}');
    expect(await reply(await call(startRoute, request))).toEqual({
      status: 200, cache: 'private, no-store',
      body: { state: 'link', attemptId: ATTEMPT, url: LINK, mode: 'code', expiresInMs: 300_000 },
    });
    expect(startAntigravitySignIn).toHaveBeenCalledWith(request.signal);
  });

  it('says so when agy is already signed in', async () => {
    jest.mocked(startAntigravitySignIn).mockResolvedValue({ state: 'signed_in' });
    expect((await reply(await call(startRoute, post(`${BASE}/sign-in`)))).body).toEqual({ state: 'signed_in' });
  });

  it.each([
    ['not approved', antigravityProblem('sign_in_not_approved'), 502, 'sign_in_not_approved'],
    ['an outdated agy', antigravityProblem('agy_outdated', { version: '1.4.8' }), 503, 'agy_outdated'],
    ['someone other than the sign-in holder', new AntigravitySignInError('antigravity_sign_in_one_person', 'Only the first admin may use it.'), 403, 'antigravity_sign_in_one_person'],
    ['no host access', new HostAccessRequiredError('command-line-model'), 403, 'HOST_ACCESS_REQUIRED'],
  ])('answers %s with FLUJO\'s text and code', async (_case, error, status, code) => {
    jest.mocked(startAntigravitySignIn).mockRejectedValue(error);
    expect(await reply(await call(startRoute, post(`${BASE}/sign-in`)))).toEqual({
      status, cache: 'private, no-store', body: { error: (error as Error).message, code },
    });
  });

  it('never passes on an unexpected error\'s text', async () => {
    jest.mocked(startAntigravitySignIn).mockRejectedValue(new Error('agy said: person@example.com token ya29.secret'));
    const answer = await reply(await call(startRoute, post(`${BASE}/sign-in`)));
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toMatch(/person@example\.com|ya29/);
  });

  it('starts nothing while FLUJO is locked or inside automatic work', async () => {
    jest.mocked(assertUnlocked).mockResolvedValueOnce(NextResponse.json({ error: 'locked' }, { status: 423 }));
    expect((await call(startRoute, post(`${BASE}/sign-in`))).status).toBe(423);
    jest.mocked(hasExecutionExtensionContext).mockReturnValue(true);
    const refused = await reply(await call(startRoute, post(`${BASE}/sign-in`)));
    expect([refused.status, refused.cache]).toEqual([403, 'private, no-store']);
    expect(startAntigravitySignIn).not.toHaveBeenCalled();
  });

  it('starts and finishes nothing on a hosted FLUJO (FLUJO_HOSTED_CUSTOMER), which never runs Antigravity', async () => {
    process.env.FLUJO_HOSTED_CUSTOMER = '1';
    try {
      const started = await reply(await call(startRoute, post(`${BASE}/sign-in`)));
      expect(started).toMatchObject({ status: 403, cache: 'private, no-store',
        body: { code: 'hosted_customer_refused', error: expect.stringMatching(/does not run Claude Code, Codex or Antigravity models/) } });
      expect((await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`, '{"code":"abc"}'))).status).toBe(403);
      expect(startAntigravitySignIn).not.toHaveBeenCalled();
      expect(finishAntigravitySignIn).not.toHaveBeenCalled();
    } finally {
      delete process.env.FLUJO_HOSTED_CUSTOMER;
    }
  });
});

describe('POST /api/model/antigravity/sign-in/<attemptId>', () => {
  it('hands the pasted code to the attempt', async () => {
    expect(await reply(await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`, JSON.stringify({ code: '4/0Abc' })))))
      .toEqual({ status: 200, cache: 'private, no-store', body: { state: 'signed_in' } });
    expect(finishAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT, '4/0Abc');
  });

  it('finishes without a code after a sign-in in a browser on this computer', async () => {
    expect((await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`))).status).toBe(200);
    expect((await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`, '{}'))).status).toBe(200);
    expect(jest.mocked(finishAntigravitySignIn).mock.calls).toEqual([[ATTEMPT, undefined], [ATTEMPT, undefined]]);
  });

  it.each([
    ['a body above 4 KiB', JSON.stringify({ code: 'x'.repeat(4096) })],
    ['a body that is not JSON', 'code=4/0Abc'],
    ['a list', '["4/0Abc"]'],
    ['a code that is not text', JSON.stringify({ code: 42 })],
  ])('refuses %s without touching the attempt', async (_case, body) => {
    expect(await reply(await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`, body)))).toEqual({
      status: 400, cache: 'private, no-store', body: { error: 'Send at most the code from the Antigravity page.', code: 'sign_in_code_invalid' },
    });
    expect(finishAntigravitySignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['sign_in_code_invalid', 400],
    ['sign_in_attempt_ended', 404],
    ['sign_in_not_finished', 409],
  ] as const)('answers %s with status %i', async (code, status) => {
    const error = new AntigravitySignInFlowError(code);
    jest.mocked(finishAntigravitySignIn).mockRejectedValue(error);
    expect((await reply(await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`, '{"code":"abc"}')))).body)
      .toEqual({ error: error.message, code });
    expect((await call(finishRoute, post(`${BASE}/sign-in/${ATTEMPT}`, '{"code":"abc"}'))).status).toBe(status);
  });
});

describe('DELETE /api/model/antigravity/sign-in/<attemptId>', () => {
  it('cancels the attempt', async () => {
    expect(await reply(await call(cancelRoute, new Request(`${BASE}/sign-in/${ATTEMPT}`, { method: 'DELETE' }))))
      .toEqual({ status: 200, cache: 'private, no-store', body: { state: 'cancelled' } });
    expect(cancelAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT);
  });

  it('needs an unlocked FLUJO', async () => {
    jest.mocked(assertUnlocked).mockResolvedValueOnce(NextResponse.json({ error: 'locked' }, { status: 423 }));
    expect((await call(cancelRoute, new Request(`${BASE}/sign-in/${ATTEMPT}`, { method: 'DELETE' }))).status).toBe(423);
    expect(cancelAntigravitySignIn).not.toHaveBeenCalled();
  });
});

describe('POST /api/model/antigravity/sign-out', () => {
  it('signs out', async () => {
    expect(await reply(await call(signOutRoute, post(`${BASE}/sign-out`, '{}'))))
      .toEqual({ status: 200, cache: 'private, no-store', body: { state: 'signed_out' } });
  });

  it('answers an agy without logout with FLUJO\'s text', async () => {
    const problem = antigravityProblem('agy_incompatible');
    jest.mocked(signOutAntigravity).mockRejectedValue(problem);
    expect(await reply(await call(signOutRoute, post(`${BASE}/sign-out`)))).toEqual({
      status: 503, cache: 'private, no-store', body: { error: problem.message, code: 'agy_incompatible' },
    });
  });
});

it('every sign-in route needs host access in multi-user mode', () => {
  for (const [path, method] of [['/api/model/antigravity/sign-in', 'POST'], [`/api/model/antigravity/sign-in/${ATTEMPT}`, 'POST'],
    [`/api/model/antigravity/sign-in/${ATTEMPT}`, 'DELETE'], ['/api/model/antigravity/sign-out', 'POST']]) {
    expect(routeCapabilityFor(path, method)?.kind).toBe('host');
  }
});
