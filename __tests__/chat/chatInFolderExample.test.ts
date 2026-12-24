/** The example of the API reference starts a chat that works in the folder it names. */
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import { API_GROUPS } from '@/frontend/components/Docs/apiReference';
import { synthesizeQuickChatFlow, type QuickChatSelection } from '@/utils/shared/quickChat';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/backend/services/flow/quickChat', () => ({
  buildQuickChatFlow: async (selection: QuickChatSelection) => ({
    success: true,
    flow: synthesizeQuickChatFlow(selection, {
      models: [{ id: 'm1', name: 'm1' }], servers: [{ name: 'filesystem' }], serverTools: { filesystem: ['read_file'] },
    }).flow,
  }),
}));

it('starts a chat in a folder with the calls of the example', async () => {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-example-project-')));
  const example = API_GROUPS.flatMap(group => group.endpoints).find(endpoint => endpoint.path === '/api/flow/quick-chat')!.details!;
  const code = example.slice(example.indexOf('const post')).replace('C:/Projects/my-app', folder.replace(/\\/g, '/'));
  const { addProject } = await import('@/backend/services/projects/projectStore');
  const { parseRequestParameters } = await import('@/app/v1/chat/completions/requestParser');
  await addProject(folder);
  const handlers: Record<string, (request: NextRequest) => Promise<Response>> = {
    '/api/flow/quick-chat': (await import('@/app/api/flow/quick-chat/route')).POST,
    '/v1/chat/conversations': (await import('@/app/v1/chat/conversations/route')).POST,
    '/api/projects': (await import('@/app/api/projects/route')).POST,
  };
  let message: Awaited<ReturnType<typeof parseRequestParameters>> | undefined;
  const fetchFlujo = async (url: string, init?: { method: string; headers: Record<string, string>; body: string }) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/model') return Response.json([{ id: 'm1' }]);
    const request = new NextRequest(url, { ...init, headers: { ...init!.headers, host: 'localhost:4200' } });
    if (pathname !== '/v1/chat/completions') return handlers[pathname](request);
    message = await parseRequestParameters(request);
    return Response.json({ choices: [{ message: { content: 'It is an app.' } }] });
  };
  const printed: string[] = [];
  await new Function('fetch', 'console', `return (async () => {${code}})()`)(fetchFlujo, { log: (line: string) => printed.push(line) });

  expect(printed).toEqual(['It is an app.']);
  const { readChatFolder } = await import('@/backend/services/projects/projectStore');
  expect(message).toMatchObject({ appendMessages: true, conversation_id: expect.any(String) });
  expect(await readChatFolder(message!.conversation_id!)).toMatchObject({ folder, stored: { path: folder } });
  await fs.rm(folder, { recursive: true });
});
