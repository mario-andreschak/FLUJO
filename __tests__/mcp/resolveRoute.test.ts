/** @jest-environment node */
import { NextRequest } from 'next/server';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
const saved = jest.fn();
jest.mock('@/backend/services/mcp', () => ({ mcpService: { updateServerConfig: () => saved(), listServerTools: () => saved() } }));

import { POST } from '@/app/api/mcp/resolve/route';

const resolve = (source: unknown) => POST(new NextRequest('http://localhost/api/mcp/resolve', {
  method: 'POST',
  body: JSON.stringify({ source }),
}));

describe('POST /api/mcp/resolve', () => {
  afterEach(() => expect(saved).not.toHaveBeenCalled());

  it('turns a command into a config without starting or saving it', async () => {
    const response = await resolve('npx -y @acme/tools --flag');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      config: { transport: 'stdio', command: 'npx', args: ['-y', '@acme/tools', '--flag'] },
      missingInputs: [],
    });
  });

  it('turns an address into a config', async () => {
    expect(await (await resolve('https://mcp.example.com/mcp')).json())
      .toMatchObject({ config: { transport: 'streamable', serverUrl: 'https://mcp.example.com/mcp' } });
  });

  it('says why something cannot be added', async () => {
    const response = await resolve('{ "command": ');
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'The MCP server JSON is not valid JSON.' });
  });

  it.each<[string, () => Promise<Response>]>([
    ['GitHub cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
    ['the server.json of a repository is broken', async () => Response.json({ sha: 'a'.repeat(40), content: btoa('{ broken') })],
  ])('answers in plain words when %s', async (_reason, github) => {
    const fetch = jest.spyOn(global, 'fetch').mockImplementation(github);
    const response = await resolve('https://github.com/acme/tools');
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'FLUJO could not read this. Check it and your internet connection, then try again.', code: 'app-source-unreadable' });
    expect(fetch).toHaveBeenCalled();
    fetch.mockRestore();
  });
});
