import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import type { Page } from '@playwright/test';
import type { ChatPageStreamRequest, MatterAnswer, SendMessage, StopChat } from '@/shared/types/chatPage';
import { StandInNetwork, StandInServer } from '../../__tests__/frontend/chat/standInServer';

type Api = ReturnType<StandInNetwork['api']>;
interface Asked {
  /** What stands in the brackets of the path. */
  ids: string[];
  query: Record<string, string>;
  body: () => Promise<unknown>;
  request: IncomingMessage;
}

/** What the rest of FLUJO says to the box: somebody to answer, somebody to name, a folder with files. */
const others: Record<string, unknown> = {
  '/api/model': [
    { id: 'model-1', name: 'claude', displayName: 'Claude Opus', provider: 'anthropic' },
    { id: 'model-2', name: 'gpt', displayName: 'GPT 6.1', provider: 'openai' },
  ],
  '/api/flow': [
    { id: 'flow-1', name: 'Sales agent', description: 'Writes offers and follows up on them', nodes: [], edges: [] },
    { id: 'flow-2', name: 'Release check', description: 'Runs every test and writes the notes', nodes: [], edges: [] },
  ],
  '/v1/personas': [],
  '/api/mcp/servers': [{ name: 'calendar' }, { name: 'github' }],
  '/api/projects': { projects: [
    { path: 'C:\\work\\shop', name: 'shop' },
    { path: 'C:\\work\\annual-report-for-the-northern-region', name: 'annual-report-for-the-northern-region' },
  ] },
  '/api/workflow-commands': { commands: [{ name: 'review-everything', description: 'Reads every changed file with many helpers' }] },
};
const files = ['src/cart.ts', 'src/checkout/payment.ts', 'docs/cart.md'];

/** The file search says what it found so far, line by line, until it has looked everywhere. */
function findFiles(query: string, response: ServerResponse) {
  const items = files.filter(path => path.includes(query)).map(path => ({
    path: `C:\\work\\shop\\${path.replaceAll('/', '\\')}`, name: path.split('/').at(-1), isDirectory: false,
  }));
  response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
  response.write(`${JSON.stringify({ items: items.slice(0, 1), more: items.length > 1, done: false })}\n`);
  response.end(`${JSON.stringify({ items, more: false, done: true })}\n`);
}

const routes = (api: Api, arrived: Map<string, number>): Array<[string, RegExp, (asked: Asked) => Promise<unknown>]> => {
  const chat = '/v1/chat/conversations/([^/]+)';
  const message = `${chat}/messages/([^/]+)`;
  const exactly = (path: string) => new RegExp(`^${path}$`);
  return [
    ['GET', exactly('/v1/chat/conversations/list'), ({ query }) => api.list({ ...query, limit: 60 })],
    ['GET', exactly('/v1/chat/conversations/search'), ({ query: { q, ...query } }) => api.searchChats({ ...query, q, limit: 60 })],
    ['GET', exactly('/v1/chat/conversations/filters'), () => api.filterChoices()],
    ['GET', exactly('/api/needs-you'), () => api.needsYou()],
    ['POST', exactly('/api/needs-you/([^/]+)'), async ({ ids: [id], body }) => api.answerMatter(id, await body() as MatterAnswer)],
    ['GET', exactly(`${chat}/open`), ({ ids: [id], query }) => api.openChat(id, { around: query.around })],
    ['GET', exactly(`${chat}/messages`), ({ ids: [id], query }) => api.messages(id, query)],
    ['POST', exactly(`${chat}/messages`), async ({ ids: [id], body }) => api.sendMessage(id, await body() as SendMessage)],
    ['PATCH', exactly(message), async ({ ids: [id, sent], body }) => api.patchMessage(id, sent, await body() as object)],
    ['DELETE', exactly(message), ({ ids: [id, sent] }) => api.deleteMessage(id, sent)],
    ['POST', exactly(`${chat}/stop`), async ({ ids: [id], body }) => api.stopChat(id, await body() as StopChat)],
    ['PATCH', exactly(`${chat}/setup`), async ({ ids: [id], body }) => api.changeSetup(id, await body() as Parameters<Api['changeSetup']>[1])],
    ['PUT', exactly('/api/uploads/([^/]+)'), async ({ ids: [id], query, request }) => {
      let end = Number(query.offset);
      for await (const piece of request) end += (piece as Buffer).length;
      const received = Math.max(end, arrived.get(id) ?? 0);
      arrived.set(id, received);
      return { received };
    }],
    ['PUT', exactly('/api/chat/attachments/([^/]+)'), ({ ids: [id], query }) =>
      api.uploadFile({ id, name: query.name, type: query.type }, { size: arrived.get(id) ?? 0 } as Blob, {
        signal: new AbortController().signal, onProgress: () => undefined,
      })],
    ...Object.entries(others).map(([path, answer]): [string, RegExp, () => Promise<unknown>] =>
      ['GET', exactly(path), async () => answer]),
  ];
};

/** The stand-in server of the chat page behind real requests, so that a browser can use it. */
export async function startChatStandIn() {
  const server = new StandInServer();
  const network = new StandInNetwork(server);
  const api = network.api();
  const arrived = new Map<string, number>();
  const known = routes(api, arrived);

  const stream = (request: ChatPageStreamRequest, response: ServerResponse) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const stop = server.listen(
      request,
      word => response.write(`event: ${word.type}\ndata: ${JSON.stringify(word.data)}\n\n`),
      () => response.end(),
    );
    response.on('close', stop);
  };
  const numbers = (query: Record<string, string>): ChatPageStreamRequest => ({
    chat: query.chat,
    ...Object.fromEntries(['list', 'matters', 'from'].flatMap(name => name in query ? [[name, Number(query[name])]] : [])),
  });

  const http = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://stand-in');
    const { workspace: _, ...query } = Object.fromEntries(searchParams);
    if (pathname === '/v1/chat/stream') {
      stream(numbers(query), response);
      return;
    }
    if (pathname === '/api/reference-search/files') {
      findFiles(query.q, response);
      return;
    }
    const say = (status: number, answer: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(answer));
    };
    const found = known.flatMap(([method, path, answer]) => {
      const parts = method === request.method ? path.exec(pathname) : null;
      return parts ? [{ answer, ids: parts.slice(1).map(decodeURIComponent) }] : [];
    })[0];
    if (!found) {
      say(404, { error: 'Nothing here' });
      return;
    }
    found.answer({ ids: found.ids, query, request, body: () => json(request) }).then(
      answer => say(200, answer),
      (error: Error & { status?: number }) => say(error.status ?? 500, { error: error.message }),
    );
  });
  await new Promise<void>(resolve => { http.listen(0, '127.0.0.1', resolve); });
  const { port } = http.address() as AddressInfo;

  const isOurs = ({ pathname }: URL) => pathname.startsWith('/v1/chat/') || pathname.startsWith('/api/needs-you')
    || pathname.startsWith('/api/uploads/') || pathname.startsWith('/api/chat/attachments/') || pathname === '/api/reference-search/files' || pathname in others;
  return {
    server,
    network,
    /** How much of each uploaded file is here. */
    arrived: arrived as ReadonlyMap<string, number>,
    /** Everything the chat page asks for in this window comes from here. */
    async use(page: Page) {
      await page.context().route(isOurs, async route => {
        const { pathname, search } = new URL(route.request().url());
        await route.continue({ url: `http://127.0.0.1:${port}${pathname}${search}` });
      });
    },
    async close() {
      http.closeAllConnections();
      await new Promise(resolve => { http.close(resolve); });
    },
  };
}
