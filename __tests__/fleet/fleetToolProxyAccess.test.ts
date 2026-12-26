/**
 * A linked machine reaches this FLUJO's tool servers through `/mcp-proxy/[server]` (#1884). With the fleet
 * `tools` scope it may use every enabled server but FLUJO's own; an ordinary local caller still needs "expose as
 * MCP server".
 */

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/fleet/internalAuth', () => ({ readFleetPrincipal: jest.fn(async () => null) }));
jest.mock('@/backend/services/mcp/proxyForward', () => ({
  isLocalRequest: jest.requireActual('@/utils/http/localRequest').isLocalRequest,
  isServerExposed: jest.fn(async () => false),
  getProxyCapabilities: jest.fn(async () => ({})),
  proxyListTools: jest.fn(async () => ({ tools: [] })),
  proxyCallTool: jest.fn(),
  proxyListResources: jest.fn(async () => ({ resources: [] })),
  proxyListResourceTemplates: jest.fn(async () => ({ resourceTemplates: [] })),
  proxyReadResource: jest.fn(),
  proxyListSkills: jest.fn(), proxyGetSkill: jest.fn(), proxyReadSkillDirectory: jest.fn(),
}));

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));

import { POST } from '@/app/mcp-proxy/[server]/route';
import { isServerExposed } from '@/backend/services/mcp/proxyForward';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';

const call = () => POST(new Request('http://localhost:4200/mcp-proxy/github', {
  method: 'POST',
  headers: { host: 'localhost:4200', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
}), { params: Promise.resolve({ server: 'github' }) });

beforeEach(() => jest.clearAllMocks());

it('asks for the linked-machine rule with the scopes the caller\'s link grants', async () => {
  expect((await call()).status).toBe(404);
  expect(isServerExposed).toHaveBeenLastCalledWith('github', {});

  jest.mocked(readFleetPrincipal).mockResolvedValueOnce({ peerId: 'm_abcdefghijklmnopqrstuvwxyz', scopes: ['read', 'chat'] });
  await call();
  expect(isServerExposed).toHaveBeenLastCalledWith('github', { linkedMachine: ['read', 'chat'] });

  jest.mocked(readFleetPrincipal).mockResolvedValueOnce({ peerId: 'm_abcdefghijklmnopqrstuvwxyz', scopes: ['tools'] });
  await call();
  expect(isServerExposed).toHaveBeenLastCalledWith('github', { linkedMachine: ['tools'] });
});

it('tells a linked machine that FLUJO is locked here, and answers an ordinary caller as before', async () => {
  jest.mocked(assertUnlocked).mockImplementation(async () => Response.json({ error: 'encryption_locked' }, { status: 423 }) as never);
  expect((await call()).status).toBe(404);
  jest.mocked(readFleetPrincipal).mockResolvedValueOnce({ peerId: 'm_abcdefghijklmnopqrstuvwxyz', scopes: ['tools'] });
  expect((await call()).status).toBe(423);
});
