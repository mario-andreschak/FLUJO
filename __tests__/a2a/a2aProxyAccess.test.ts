import { NextRequest } from 'next/server';

const workerMode = jest.fn(() => false);
const snapshotDenied = jest.fn<ReturnType<typeof Response.json> | null, [Request]>(() => null);
const accountGate = jest.fn(async () => ({ kind: 'off' as const }));
const ownerDenied = jest.fn(async () => null);

jest.mock('@/backend/services/workspace/workerMode', () => ({
  isWorkerMode: () => workerMode(),
}));
jest.mock('@/backend/services/workspace/snapshotControlAuth', () => ({
  assertSnapshotBearer: (request: Request) => snapshotDenied(request),
}));
jest.mock('@/backend/services/accounts/requestAccess', () => ({
  gateAccountRequest: (...args: unknown[]) => accountGate(...args as []),
}));
jest.mock('@/backend/services/security/ownerAccess', () => ({
  assertOwnerRequest: (...args: unknown[]) => ownerDenied(...args as []),
  resolveOwnerRequest: jest.fn(async () => ({ ok: false, response: new Response(null, { status: 401 }) })),
  isRemoteAvatarVoiceRequest: jest.fn(() => false),
  assertRemoteAvatarVoiceOrigin: jest.fn(() => null),
}));
jest.mock('@/backend/services/security/bundledFlujoWorkload', () => ({
  resolveBundledFlujoWorkloadRequest: jest.fn(async () => ({ kind: 'none' })),
}));
jest.mock('@/backend/execution/extensions', () => ({
  authorizeExecutionTransport: jest.fn(() => undefined),
}));
jest.mock('@/backend/services/fleet/internalAuth', () => ({
  checkFleetPrincipal: jest.fn(async () => ({ kind: 'none' })),
}));
jest.mock('@/backend/services/fleet/relayTokens', () => ({
  checkFleetRelayRequest: jest.fn(async () => ({ kind: 'none' })),
}));
jest.mock('@/backend/services/fleet/wire', () => ({
  isFleetProtocolPath: jest.fn(() => false),
}));
jest.mock('@/backend/services/a2a/peers', () => ({
  checkA2ARelayRequest: jest.fn(async () => ({ kind: 'none' })),
}));

import { config, proxy } from '@/proxy';
import { isPublicWellKnownPath } from '@/utils/http/publicApiAllowlist';

const request = (pathname: string, method = 'GET') => new NextRequest(
  `http://localhost:4200${pathname}`,
  { method, headers: { host: 'localhost:4200' } },
);
const passed = (response: Response) => response.headers.get('x-middleware-next') === '1';

describe('A2A proxy access modes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    workerMode.mockReturnValue(false);
    snapshotDenied.mockReturnValue(null);
    accountGate.mockResolvedValue({ kind: 'off' });
    ownerDenied.mockResolvedValue(null);
  });

  it.each(['/.well-known/agent-card.json', '/v1/a2a', '/v1/a2a/card'])(
    'admits %s through the ordinary owner boundary',
    async (pathname) => {
      expect(passed(await proxy(request(pathname)))).toBe(true);
      expect(ownerDenied).toHaveBeenCalled();
    },
  );

  it.each(['/.well-known/agent-card.json', '/v1/a2a', '/v1/a2a/card'])(
    'admits an authenticated multi-user request to %s without the owner policy',
    async (pathname) => {
      accountGate.mockResolvedValueOnce({ kind: 'allowed' } as never);
      expect(passed(await proxy(request(pathname)))).toBe(true);
      expect(ownerDenied).not.toHaveBeenCalled();
    },
  );

  it.each(['/.well-known/agent-card.json', '/v1/a2a', '/v1/a2a/card'])(
    'requires the worker bearer even for public A2A surface %s',
    async (pathname) => {
      workerMode.mockReturnValueOnce(true);
      snapshotDenied.mockReturnValueOnce(Response.json({ error: 'worker bearer required' }, { status: 401 }));
      const response = await proxy(request(pathname));
      expect(response.status).toBe(401);
      expect(passed(response)).toBe(false);
    },
  );

  it('matches and publicly classifies only the exact A2A well-known card path', () => {
    expect(config.matcher).toContain('/.well-known/agent-card.json');
    expect(config.matcher).not.toContain('/.well-known/:path*');
    expect(isPublicWellKnownPath('/.well-known/agent-card.json')).toBe(true);
    expect(isPublicWellKnownPath('/.well-known/other.json')).toBe(false);
    expect(isPublicWellKnownPath('/.well-known/agent-card.json/extra')).toBe(false);
  });
});
