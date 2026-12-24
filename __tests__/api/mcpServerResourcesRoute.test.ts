const listServerResources = jest.fn(async (..._args: unknown[]) => ({ resources: [] }));

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    listServerResources: (...args: unknown[]) => listServerResources(...args),
    listServerResourceTemplates: async () => ({ resourceTemplates: [] }),
  },
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/mcp/servers/[name]/resources/route';

it.each([
  ['?conversationId=chat-1', 'chat-1'],
  ['', undefined],
  ['?conversationId=../../x', undefined],
])('lists for the chat named in "%s"', async (query, chat) => {
  const response = await GET(
    new NextRequest(`http://localhost/api/mcp/servers/filesystem/resources${query}`),
    { params: Promise.resolve({ name: 'filesystem' }) },
  );
  expect(response.status).toBe(200);
  expect(listServerResources).toHaveBeenLastCalledWith('filesystem', undefined, chat);
});
