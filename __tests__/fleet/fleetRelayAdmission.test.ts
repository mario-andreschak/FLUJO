/**
 * "Use here" relays (#1884) are FLUJO calling itself: a model or tool server made by "use here" reaches
 * `/api/fleet/machines/[machineId]/v1/*` and `/mcp/[server]` over loopback with its relay token. The token is its only
 * credential, so it must pass the owner policy and multi-user mode, while the same paths without a valid token are
 * refused by `src/proxy.ts`, by the handler boundary and by the route itself.
 */

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/model', () => ({ modelService: {} }));
jest.mock('@/backend/services/model/storedModels', () => ({
  loadStoredModels: async () => ({ models: [{ id: 'qwen-on-box', baseUrl: 'http://127.0.0.1:4200/api/fleet/machines/m_abcdefghijklmnopqrstuvwxyz/v1' }], healed: 0 }),
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: async () => [{ name: 'github-on-box', transport: 'streamable', serverUrl: 'http://127.0.0.1:4200/api/fleet/machines/m_abcdefghijklmnopqrstuvwxyz/mcp/github' }],
  },
}));
jest.mock('@/backend/services/fleet/client', () => ({ fleetFetch: jest.fn(), fleetJson: jest.fn() }));

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { POST as modeRoute } from '@/app/api/accounts/mode/route';
import { GET as modelsRelay } from '@/app/api/fleet/machines/[machineId]/v1/models/route';
import { POST as responsesRelay } from '@/app/api/fleet/machines/[machineId]/v1/responses/route';
import { POST as cancelRelay } from '@/app/api/fleet/machines/[machineId]/v1/responses/[responseId]/cancel/route';
import { POST as mcpRelay } from '@/app/api/fleet/machines/[machineId]/mcp/[server]/route';
import { fleetFetch } from '@/backend/services/fleet/client';
import { checkFleetRelayRequest, forgetRelayTokens, withNewRelayToken } from '@/backend/services/fleet/relayTokens';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { issueOwnerCredential } from '@/backend/services/security/ownerCredentials';
import { DEFAULT_WORKSPACE } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';

const HOST = '127.0.0.1:4200';
const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const OTHER = 'm_zyxwvutsrqponmlkjihgfedcba';
const RELAYS = [
  ['GET', `/api/fleet/machines/${MACHINE}/v1/models`],
  ['POST', `/api/fleet/machines/${MACHINE}/v1/responses`],
  ['POST', `/api/fleet/machines/${MACHINE}/v1/responses/resp_abc123/cancel`],
  ['POST', `/api/fleet/machines/${MACHINE}/mcp/github`],
] as const;

function relayRequest(method: string, route: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://${HOST}${route}`, {
    method,
    headers: { host: HOST, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(method === 'POST' ? { body: '{"model":"model-Qwen","messages":[]}' } : {}),
  });
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const tokenFor = (route: string) => (route.includes('/mcp/') ? toolToken : token);
const passed = (response: Response) => response.headers.get('x-middleware-next') === '1';
const params = (value: Record<string, string>) => ({ params: Promise.resolve(value) });

async function routeFor(method: string, route: string, request: Request): Promise<Response> {
  if (route.endsWith('/v1/models')) return modelsRelay(request, params({ machineId: MACHINE }) as never);
  if (route.endsWith('/v1/responses')) return responsesRelay(request, params({ machineId: MACHINE }) as never);
  if (route.endsWith('/cancel')) return cancelRelay(request, params({ machineId: MACHINE, responseId: 'resp_abc123' }) as never);
  return mcpRelay(request, params({ machineId: MACHINE, server: 'github' }) as never);
}

let restore: () => Promise<void>;
let dir: string;
let token: string;
let toolToken: string;
const savedOwnerFile = process.env.FLUJO_OWNER_AUTH_FILE;

beforeEach(async () => {
  ({ dir, restore } = await useTemporaryDataDir());
  await fs.mkdir(path.join(dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  await mutateLinks(() => ({ links: [{ machineId: MACHINE, card: { machineId: MACHINE, publicKey: 'k' }, scopesGranted: [], scopesHeld: ['models'], pairedAt: '' } as never], result: undefined }));
  token = await withNewRelayToken(MACHINE, { workspace: DEFAULT_WORKSPACE, kind: 'model', id: 'qwen-on-box' }, async made => made);
  toolToken = await withNewRelayToken(MACHINE, { workspace: DEFAULT_WORKSPACE, kind: 'tool-server', id: 'github' }, async made => made);
  jest.mocked(fleetFetch).mockReset().mockImplementation(async () => new Response('{"object":"list","data":[]}', {
    headers: { 'content-type': 'application/json' },
  }));
});

afterEach(async () => {
  if (savedOwnerFile === undefined) delete process.env.FLUJO_OWNER_AUTH_FILE;
  else process.env.FLUJO_OWNER_AUTH_FILE = savedOwnerFile;
  await restore();
});

async function ownerPolicyOn(): Promise<string> {
  const policyFile = path.join(dir, 'owner.json');
  const issued = issueOwnerCredential(['openai:execute', 'control:admin', 'secrets:read'], Date.now() + 60_000);
  await fs.writeFile(policyFile, JSON.stringify({ schemaVersion: 1, ownerId: 'owner', credentials: [issued.record] }), { mode: 0o600 });
  process.env.FLUJO_OWNER_AUTH_FILE = policyFile;
  return issued.token;
}

describe('which requests count as a relay call', () => {
  it('needs a relay path, a relay token for that machine, and a call from this computer', async () => {
    expect((await checkFleetRelayRequest(relayRequest('GET', `/api/fleet/machines/${MACHINE}/v1/models`, bearer(token)))).kind).toBe('relay');
    expect((await checkFleetRelayRequest(relayRequest('GET', `/api/fleet/machines/${MACHINE}/v1/models`))).kind).toBe('none');
    expect((await checkFleetRelayRequest(relayRequest('GET', '/api/fleet', bearer(token)))).kind).toBe('none');
    expect((await checkFleetRelayRequest(relayRequest('POST', `/api/fleet/machines/${MACHINE}/use`, bearer(token)))).kind).toBe('none');
    const otherMachine = await checkFleetRelayRequest(relayRequest('GET', `/api/fleet/machines/${OTHER}/v1/models`, bearer(token)));
    expect(otherMachine.kind).toBe('refused');
    if (otherMachine.kind === 'refused') expect((await otherMachine.response.json()).problem.code).toBe('NOT_LINKED');
    const forwarded = await checkFleetRelayRequest(relayRequest('GET', `/api/fleet/machines/${MACHINE}/v1/models`, { ...bearer(token), 'x-forwarded-for': '203.0.113.9' }));
    expect(forwarded.kind).toBe('refused');
    if (forwarded.kind === 'refused') expect((await forwarded.response.json()).problem.message).toContain('only answers FLUJO itself');
  });
});

describe.each([
  ['with the owner policy on', async () => { await ownerPolicyOn(); }],
  ['in multi-user mode', async () => {
    const turnedOn = await modeRoute(new NextRequest(`http://localhost:4200/api/accounts/mode`, {
      method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, name: 'anna', password: 'a long enough admin passphrase' }),
    }));
    expect(turnedOn.status).toBe(200);
  }],
] as const)('"use here" relays %s', (_label, setUp) => {
  beforeEach(async () => { await setUp(); }, 60_000);

  it.each(RELAYS)('%s %s passes the proxy, the handler boundary and the route with its relay token', async (method, route) => {
    expect(passed(await proxy(relayRequest(method, route, bearer(tokenFor(route)))))).toBe(true);
    const answer = await routeFor(method, route, relayRequest(method, route, bearer(tokenFor(route))));
    expect(answer.status).toBe(200);
    expect(jest.mocked(fleetFetch)).toHaveBeenCalledWith(MACHINE, expect.stringMatching(/^\/(v1\/models|v1\/responses|v1\/responses\/resp_abc123\/cancel|mcp-proxy\/github)$/), expect.anything());
  }, 30_000);

  it.each(RELAYS)('%s %s is refused without a valid relay token', async (method, route) => {
    const wrong = `flujo-fleet-relay-${'x'.repeat(43)}`;
    for (const headers of [{}, bearer(wrong), bearer('not-a-relay-token')]) {
      const viaProxy = await proxy(relayRequest(method, route, headers));
      const viaRoute = await routeFor(method, route, relayRequest(method, route, headers));
      expect(viaRoute.status === 401 || viaRoute.status === 403).toBe(true);
      if (!passed(viaProxy)) expect(viaProxy.status === 401 || viaProxy.status === 403).toBe(true);
    }
    expect(jest.mocked(fleetFetch)).not.toHaveBeenCalled();
  }, 30_000);

  it('stops answering once the machine is unlinked and its tokens are forgotten', async () => {
    const [method, route] = RELAYS[1];
    await forgetRelayTokens(MACHINE);
    const viaProxy = await proxy(relayRequest(method, route, bearer(token)));
    expect(viaProxy.status).toBe(403);
    expect(viaProxy.headers.get('x-flujo-fleet-problem')).toBe('NOT_USED_HERE');
    const handler = jest.fn(async () => Response.json({ ok: true }));
    const wrapped = withWorkspaceRoute(handler as never) as unknown as (request: Request) => Promise<Response>;
    expect((await wrapped(relayRequest(method, route, bearer(token)))).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  }, 30_000);
});

it('a relay token opens only the relay routes, never another owner route', async () => {
  const ownerToken = await ownerPolicyOn();
  const plain = await proxy(new NextRequest(`http://${HOST}/api/fleet/links`, { headers: { host: HOST, ...bearer(token) } }));
  expect(plain.status).toBe(401);
  const owner = await proxy(new NextRequest(`http://${HOST}/api/fleet/links`, { headers: { host: HOST, ...bearer(ownerToken) } }));
  expect(passed(owner)).toBe(true);
});
