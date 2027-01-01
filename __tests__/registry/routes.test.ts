/**
 * REST route tests for the registry account/publish endpoints (issue #197):
 * the localhost / DNS-rebinding guard, body validation, and the publish
 * error-code → HTTP-status mapping. The account service is mocked at the module
 * boundary; each route's own logic runs for real.
 */
import type { NextRequest } from 'next/server';

// These tests exercise the registry routes' own validation and status mapping.
// Workspace dispatch has dedicated coverage and must not run a real layout
// migration against the developer checkout from this unit-test suite.
jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: <H extends (...args: never[]) => unknown>(handler: H): H => handler,
}));
const mockWorkspaceExists = jest.fn(async (_workspace?: string) => true);
const mockEnsureWorkspaceDirs = jest.fn(async (_workspace?: string) => undefined);
jest.mock('@/utils/workspace', () => {
  const actual = jest.requireActual('@/utils/workspace');
  return {
    ...actual,
    workspaceExists: (workspace?: string) => mockWorkspaceExists(workspace),
    ensureWorkspaceDirs: (workspace?: string) => mockEnsureWorkspaceDirs(workspace),
  };
});

const authenticateMock = jest.fn();
const getAccountStatusMock = jest.fn();
const logoutMock = jest.fn();
const publishMock = jest.fn();
const deletePublishedPackageMock = jest.fn();
const requestPasswordResetMock = jest.fn();
const beginOAuthMock = jest.fn();
const completeOAuthMock = jest.fn();
const pendingOAuthWorkspaceMock = jest.fn((_state?: string) => 'default-workspace');
jest.mock('@/backend/services/registry', () => ({
  authenticate: (...a: unknown[]) => authenticateMock(...a),
  getAccountStatus: (...a: unknown[]) => getAccountStatusMock(...a),
  logout: (...a: unknown[]) => logoutMock(...a),
  publish: (...a: unknown[]) => publishMock(...a),
  deletePublishedPackage: (...a: unknown[]) => deletePublishedPackageMock(...a),
  requestPasswordReset: (...a: unknown[]) => requestPasswordResetMock(...a),
  beginOAuth: (...a: unknown[]) => beginOAuthMock(...a),
  completeOAuth: (...a: unknown[]) => completeOAuthMock(...a),
  pendingOAuthWorkspace: (state: string) => pendingOAuthWorkspaceMock(state),
}));

// Store unlocked (default encryption mode). Individual tests can override with
// `mockResolvedValueOnce(...)` to simulate the locked (423) state.
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => null),
}));

import { assertUnlocked } from '@/utils/encryption/lockGate';
import { POST as authPost } from '@/app/api/registry/auth/route';
import { POST as publishPost } from '@/app/api/registry/publish/route';
import { DELETE as packageDelete } from '@/app/api/registry/packages/route';
import { POST as resetPost } from '@/app/api/registry/auth/reset/route';
import { POST as oauthInitiatePost } from '@/app/api/registry/oauth/initiate/route';
import { GET as oauthCallbackGet } from '@/app/api/registry/oauth/callback/route';

function getReq(url: string, headers: Record<string, string> = { host: 'localhost:4200' }) {
  return new Request(url, { method: 'GET', headers }) as unknown as NextRequest;
}

const locked = () =>
  (assertUnlocked as jest.Mock).mockResolvedValueOnce(
    new Response(JSON.stringify({ error: 'encryption_locked' }), { status: 423 }),
  );

function req(url: string, body: unknown, headers: Record<string, string> = { host: 'localhost:4200' }) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

function deleteReq(url: string, body: unknown, headers: Record<string, string> = { host: 'localhost:4200' }) {
  return new Request(url, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  pendingOAuthWorkspaceMock.mockReturnValue('default-workspace');
  mockWorkspaceExists.mockResolvedValue(true);
  mockEnsureWorkspaceDirs.mockResolvedValue(undefined);
});

describe('POST /api/registry/auth (#197)', () => {
  it('authenticates a local login request', async () => {
    authenticateMock.mockResolvedValue({ status: 'authenticated', account: { signedIn: true } });
    const res = await authPost(req('http://localhost:4200/api/registry/auth', { action: 'login', email: 'a@b.c', password: 'pw' }));
    expect(res.status).toBe(200);
    expect(authenticateMock).toHaveBeenCalledWith('a@b.c', 'pw', 'login', '');
  });

  it('rejects a cross-origin (DNS-rebinding) request with 403 and never authenticates', async () => {
    const res = await authPost(
      req('http://localhost:4200/api/registry/auth', { action: 'login', email: 'a@b.c', password: 'pw' }, { host: 'localhost:4200', origin: 'https://evil.example.com' }),
    );
    expect(res.status).toBe(403);
    expect(authenticateMock).not.toHaveBeenCalled();
  });

  it('returns 400 for an invalid action', async () => {
    const res = await authPost(req('http://localhost:4200/api/registry/auth', { action: 'nope', email: 'a@b.c', password: 'pw' }));
    expect(res.status).toBe(400);
    expect(authenticateMock).not.toHaveBeenCalled();
  });

  it('returns 400 when email or password is missing', async () => {
    const res = await authPost(req('http://localhost:4200/api/registry/auth', { action: 'login', email: '' }));
    expect(res.status).toBe(400);
  });

  it('returns 400 for signup without a handle, and never authenticates', async () => {
    const res = await authPost(req('http://localhost:4200/api/registry/auth', { action: 'signup', email: 'a@b.c', password: 'pw' }));
    expect(res.status).toBe(400);
    expect(authenticateMock).not.toHaveBeenCalled();
  });

  it('authenticates a signup request with a handle', async () => {
    authenticateMock.mockResolvedValue({ status: 'authenticated', account: { signedIn: true } });
    const res = await authPost(
      req('http://localhost:4200/api/registry/auth', { action: 'signup', email: 'a@b.c', password: 'pw', handle: 'my-handle' }),
    );
    expect(res.status).toBe(200);
    expect(authenticateMock).toHaveBeenCalledWith('a@b.c', 'pw', 'signup', 'my-handle');
  });
});

describe('POST /api/registry/publish (#197)', () => {
  it('returns 400 when no manifest is supplied', async () => {
    const res = await publishPost(req('http://localhost:4200/api/registry/publish', {}));
    expect(res.status).toBe(400);
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('returns 200 with the publish result on success', async () => {
    publishMock.mockResolvedValue({ ok: true, id: 'p', url: 'https://r/p' });
    const res = await publishPost(req('http://localhost:4200/api/registry/publish', { manifest: { id: 'p' } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 'p', url: 'https://r/p' });
  });

  it.each([
    ['unconfirmed', 403],
    ['name_collision', 409],
    ['validation', 400],
    ['unauthorized', 401],
    ['not_authenticated', 401],
    ['error', 502],
  ])('maps publish code %s to HTTP %s', async (code, httpStatus) => {
    publishMock.mockResolvedValue({ ok: false, code, error: 'x' });
    const res = await publishPost(req('http://localhost:4200/api/registry/publish', { manifest: { id: 'p' } }));
    expect(res.status).toBe(httpStatus);
  });

  it('rejects a non-local Host with 403', async () => {
    const res = await publishPost(req('http://localhost:4200/api/registry/publish', { manifest: { id: 'p' } }, { host: 'evil.example.com' }));
    expect(res.status).toBe(403);
    expect(publishMock).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/registry/packages', () => {
  it('deletes a package through the authenticated registry service', async () => {
    deletePublishedPackageMock.mockResolvedValue({ ok: true });
    const res = await packageDelete(
      deleteReq('http://localhost:4200/api/registry/packages', { packageId: 'publisher/package' }),
    );
    expect(res.status).toBe(200);
    expect(deletePublishedPackageMock).toHaveBeenCalledWith('publisher/package');
  });

  it('rejects a missing package id', async () => {
    const res = await packageDelete(
      deleteReq('http://localhost:4200/api/registry/packages', {}),
    );
    expect(res.status).toBe(400);
    expect(deletePublishedPackageMock).not.toHaveBeenCalled();
  });

  it.each([
    ['not_authenticated', 401],
    ['unauthorized', 401],
    ['forbidden', 403],
    ['not_found', 404],
    ['validation', 400],
    ['error', 502],
  ])('maps deletion code %s to HTTP %s', async (code, status) => {
    deletePublishedPackageMock.mockResolvedValue({ ok: false, code, error: 'x' });
    const res = await packageDelete(
      deleteReq('http://localhost:4200/api/registry/packages', { packageId: 'publisher/package' }),
    );
    expect(res.status).toBe(status);
  });

  it('rejects a cross-origin request before deleting', async () => {
    const res = await packageDelete(
      deleteReq(
        'http://localhost:4200/api/registry/packages',
        { packageId: 'publisher/package' },
        { host: 'localhost:4200', origin: 'https://evil.example.com' },
      ),
    );
    expect(res.status).toBe(403);
    expect(deletePublishedPackageMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/registry/oauth/initiate (#207)', () => {
  it('begins OAuth locally and returns the authorization URL', async () => {
    beginOAuthMock.mockResolvedValue({ authorizationUrl: 'https://registry.example/authz', state: 's' });
    const res = await oauthInitiatePost(
      req('http://localhost:4200/api/registry/oauth/initiate', { provider: 'github' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authorizationUrl: 'https://registry.example/authz' });
    expect(beginOAuthMock).toHaveBeenCalledWith(
      'github',
      'http://localhost:4200/api/registry/oauth/callback?workspace=default-workspace',
    );
  });

  it('rejects a cross-origin (DNS-rebinding) request with 403 and never begins OAuth', async () => {
    const res = await oauthInitiatePost(
      req('http://localhost:4200/api/registry/oauth/initiate', { provider: 'github' }, { host: 'localhost:4200', origin: 'https://evil.example.com' }),
    );
    expect(res.status).toBe(403);
    expect(beginOAuthMock).not.toHaveBeenCalled();
  });

  it('returns 400 for an unsupported provider', async () => {
    const res = await oauthInitiatePost(
      req('http://localhost:4200/api/registry/oauth/initiate', { provider: 'facebook' }),
    );
    expect(res.status).toBe(400);
    expect(beginOAuthMock).not.toHaveBeenCalled();
  });

  it('comes back to the address the person uses, also behind a proxy that ends https', async () => {
    beginOAuthMock.mockResolvedValue({ authorizationUrl: 'https://registry.example/authorize', state: 's' });
    await oauthInitiatePost(req('http://localhost:4200/api/registry/oauth/initiate', { provider: 'github' }, { host: 'localhost:8443', 'x-forwarded-proto': 'https' }));
    expect(new URL(beginOAuthMock.mock.calls.at(-1)![1] as string).origin).toBe('https://localhost:8443');
  });

  it('returns 423 when the store is locked and never begins OAuth', async () => {
    locked();
    const res = await oauthInitiatePost(
      req('http://localhost:4200/api/registry/oauth/initiate', { provider: 'github' }),
    );
    expect(res.status).toBe(423);
    expect(beginOAuthMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/registry/oauth/callback (#207)', () => {
  it('is reachable cross-origin (allow-listed) and redirects to success on completion', async () => {
    completeOAuthMock.mockResolvedValue({ status: 'authenticated', account: { signedIn: true } });
    // No Origin/local guard here — the provider redirect arrives cross-origin.
    const res = await oauthCallbackGet(
      getReq('http://localhost:4200/api/registry/oauth/callback?code=abc&state=xyz', { host: 'localhost:4200', referer: 'https://registry.example/' }),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/packages?registry_oauth=success');
    expect(completeOAuthMock).toHaveBeenCalledWith('abc', 'xyz');
    expect(mockEnsureWorkspaceDirs).toHaveBeenCalledWith('default-workspace');
  });

  it('comes back to the address the person uses, also on another computer and behind a proxy that ends https', async () => {
    completeOAuthMock.mockResolvedValue({ status: 'authenticated', account: { signedIn: true } });
    const res = await oauthCallbackGet(getReq(
      'http://localhost:4200/api/registry/oauth/callback?code=abc&state=xyz', { host: 'flujo.example', 'x-forwarded-proto': 'https' },
    ));
    expect(new URL(res.headers.get('location')!).origin).toBe('https://flujo.example');
  });

  it('refuses to persist tokens when the state-selected workspace fails subtree validation', async () => {
    pendingOAuthWorkspaceMock.mockReturnValue('team-a');
    mockEnsureWorkspaceDirs.mockRejectedValueOnce(new Error('workspace userdata is a junction'));

    const res = await oauthCallbackGet(
      getReq('http://localhost:4200/api/registry/oauth/callback?code=abc&state=xyz'),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('registry_oauth=error');
    expect(completeOAuthMock).not.toHaveBeenCalled();
  });

  it('redirects to error (and never stores tokens) on invalid/expired state', async () => {
    completeOAuthMock.mockResolvedValue({ status: 'error', message: 'expired' });
    const res = await oauthCallbackGet(
      getReq('http://localhost:4200/api/registry/oauth/callback?code=abc&state=stale'),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/packages?registry_oauth=error');
  });

  it('redirects to error when the provider returned an error, without exchanging', async () => {
    const res = await oauthCallbackGet(
      getReq('http://localhost:4200/api/registry/oauth/callback?error=access_denied'),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/packages?registry_oauth=error');
    expect(completeOAuthMock).not.toHaveBeenCalled();
  });

  it('returns 423 when the store is locked and never completes OAuth', async () => {
    locked();
    const res = await oauthCallbackGet(
      getReq('http://localhost:4200/api/registry/oauth/callback?code=abc&state=xyz'),
    );
    expect(res.status).toBe(423);
    expect(completeOAuthMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/registry/auth/reset (#206)', () => {
  it('requests a password reset for a local email and returns 200', async () => {
    requestPasswordResetMock.mockResolvedValue({ success: true });
    const res = await resetPost(req('http://localhost:4200/api/registry/auth/reset', { email: 'a@b.c' }));
    expect(res.status).toBe(200);
    expect(requestPasswordResetMock).toHaveBeenCalledWith('a@b.c');
  });

  it('rejects a cross-origin (DNS-rebinding) request with 403 and never calls the service', async () => {
    const res = await resetPost(
      req('http://localhost:4200/api/registry/auth/reset', { email: 'a@b.c' }, { host: 'localhost:4200', origin: 'https://evil.example.com' }),
    );
    expect(res.status).toBe(403);
    expect(requestPasswordResetMock).not.toHaveBeenCalled();
  });

  it('returns 400 when the email is missing/empty', async () => {
    const res = await resetPost(req('http://localhost:4200/api/registry/auth/reset', { email: '   ' }));
    expect(res.status).toBe(400);
    expect(requestPasswordResetMock).not.toHaveBeenCalled();
  });

  it('surfaces a service failure as 400', async () => {
    requestPasswordResetMock.mockResolvedValue({ success: false, message: 'nope' });
    const res = await resetPost(req('http://localhost:4200/api/registry/auth/reset', { email: 'a@b.c' }));
    expect(res.status).toBe(400);
  });
});
