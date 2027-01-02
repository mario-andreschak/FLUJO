import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import type { Page } from '@playwright/test';
import type { ChatPageApi, MeetingWish, RestoreMode, WorkflowAction } from '@/frontend/chat/api';
import type {
  ChatListQuery, ChatMarks, ChatPageStreamRequest, ChatPageWord, ChatSetup, MatterAnswer, SendMessage, SharedPageWord, StopChat,
} from '@/shared/types/chatPage';
import type { UltrateamAction } from '@/shared/types/ultrateam';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { newChatOf } from '../../__tests__/frontend/chat/setup/standInServices';
import { StandInNetwork, StandInServer } from '../../__tests__/frontend/chat/standInServer';
import { installation, type Installation } from './installation';

interface Asked {
  /** What stands in the brackets of the path. */
  ids: string[];
  query: Record<string, string>;
  body: <Body>() => Promise<Body>;
  request: IncomingMessage;
}
type Route = [method: string, path: RegExp, answer: (asked: Asked) => Promise<unknown>];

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

/** What a new chat begins with there, by the rule the tests of the page go by. */
const newChatIn = (others: Installation) => {
  const all = async <Answer,>(address: keyof Installation) => await others[address](undefined) as Answer;
  return newChatOf({
    ais: () => all('GET /api/model'),
    agents: () => all('GET /api/flow'),
    agentsWithMemory: () => all('GET /v1/personas'),
    projects: async () => (await all<{ projects: Awaited<ReturnType<SetupServices['projects']>> }>('GET /api/projects')).projects,
  });
};

/** A page as long as the chat page asks for when it does not say how long. */
const PAGE = 60;

function routes(api: ChatPageApi, arrived: Map<string, number>, others: Installation): Route[] {
  const on = (method: string, path: string, answer: Route[2]): Route => [method, new RegExp(`^${path}$`), answer];
  const chats = '/v1/chat/conversations';
  const chat = `${chats}/([^/]+)`;
  const message = `${chat}/messages/([^/]+)`;
  const meeting = '/v1/meetings/([^/]+)';
  const statusOf = { asking: 'running', resting: 'paused', answered: 'completed', failed: 'error' };
  return [
    on('GET', '/v1/chat/new-chat', () => newChatIn(others)()),
    on('POST', '/v1/chat/new-chat', async ({ body }) => newChatIn(others)(await body())),
    on('GET', `${chats}/list`, ({ query }) => api.list({ ...query, limit: PAGE })),
    on('GET', `${chats}/search`, ({ query: { q, ...query } }) => api.searchChats({ ...query, q, limit: PAGE })),
    on('GET', `${chats}/filters`, () => api.filterChoices()),
    on('PATCH', `${chats}/marks`, async ({ body }) => {
      const { updates } = await body<{ updates: Array<{ id: string; marks: ChatMarks }> }>();
      return api.markChats(updates.map(({ id }) => id), updates[0].marks);
    }),
    on('POST', `${chats}/delete`, async ({ body }) => {
      const { ids = [], forGood, filter } = await body<{ ids?: string[]; forGood?: boolean; filter?: ChatListQuery }>();
      if (filter) return api.emptyTrash(filter);
      return forGood ? api.deleteForGood(ids) : api.deleteChats(ids);
    }),
    on('POST', `${chats}/restore`, async ({ body }) => api.restoreChats((await body<{ ids: string[] }>()).ids)),
    on('GET', '/api/needs-you', () => api.needsYou()),
    on('POST', '/api/needs-you/([^/]+)', async ({ ids: [id], body }) => api.answerMatter(id, await body<MatterAnswer>())),
    on('PATCH', chat, async ({ ids: [id], body }) => api.renameChat(id, (await body<{ title: string }>()).title)),
    on('GET', `${chat}/open`, ({ ids: [id], query }) => api.openChat(id, { around: query.around })),
    on('GET', `${chat}/helpers`, async ({ ids: [id] }) => ({ id, children: await api.helpers(id) })),
    on('GET', `${chat}/messages`, ({ ids: [id], query }) => api.messages(id, {
      ...query, limit: Number(query.limit), from: query.from === undefined ? undefined : Number(query.from),
    })),
    on('POST', `${chat}/messages`, async ({ ids: [id], body }) => api.sendMessage(id, await body<SendMessage>())),
    on('PATCH', message, async ({ ids: [id, sent], body }) => api.patchMessage(id, sent, await body())),
    on('DELETE', message, ({ ids: [id, sent] }) => api.deleteMessage(id, sent)),
    on('POST', `${chat}/stop`, async ({ ids: [id], body }) => api.stopChat(id, await body<StopChat>())),
    on('PATCH', `${chat}/setup`, async ({ ids: [id], body }) => api.changeSetup(id, await body<ChatSetup>())),
    on('GET', `${chat}/search`, ({ ids: [id], query }) => api.findInChat(id, query.q)),
    on('GET', `${chat}/revert`, ({ ids: [id], query }) => api.previewGoBack(id, query.messageId)),
    on('POST', `${chat}/revert`, async ({ ids: [id], body }) => {
      const back = await body<{ messageId: string; previewId: string; mode: RestoreMode; operationId: string; action?: 'undo' | 'files-again'; files: string[] }>();
      const goAgain = { undo: () => api.undoGoBack(id, back.operationId), 'files-again': () => api.putFilesBack(id, back.operationId, back.files) };
      return { filesLeft: await (back.action ? goAgain[back.action]() : api.goBack(id, back.messageId, back.previewId, back.mode, back.operationId)) };
    }),
    on('POST', `${chat}/fork`, async ({ ids: [id], body }) => {
      const branch = await body<{ messageId: string; corrects?: true; id: string }>();
      return { conversationId: await (branch.corrects ? api.correctMessage : api.branchChat)(id, branch.messageId, branch.id) };
    }),
    on('PATCH', `${chat}/disabled-messages`, async ({ ids: [id], body }) => {
      const { messageIds, disabled } = await body<{ messageIds: string[]; disabled: boolean }>();
      return api.leaveOut(id, messageIds[0], disabled);
    }),
    on('POST', `${chat}/respond`, async ({ ids: [id], body }) =>
      api.stopStep(id, (await body<{ toolCallId: string }>()).toolCallId)),
    on('GET', `${chat}/goal`, async ({ ids: [id] }) => ({ goal: await api.goal(id) })),
    on('GET', `${chat}/recovery`, async ({ ids: [id] }) => {
      const stuck = await api.stuckHelpers(id);
      return { canRetryDeepest: stuck > 0, deepestFailedCount: stuck };
    }),
    on('POST', `${chat}/recovery`, async ({ ids: [id], body }) => {
      await api.letHelpersGoOn(id, (await body<{ scope: string }>()).scope === 'deepest' ? 'all' : 'this');
      return { failed: [] };
    }),
    on('GET', `${chat}/workflows`, async ({ ids: [id] }) => ({ runs: await api.workflows(id) })),
    on('POST', `${chat}/workflows/([^/]+)`, async ({ ids: [id, run], body }) =>
      api.actOnWorkflow(id, run, (await body<{ action: WorkflowAction }>()).action)),
    on('GET', '/api/ultrateam', async ({ query }) => ({ teams: await api.teams(query.conversationId) })),
    on('PATCH', '/api/ultrateam/([^/]+)', async ({ ids: [id], body }) => api.actOnTeam(id, await body<UltrateamAction>())),
    on('GET', '/v1/meetings', async ({ query }) => (await api.secondOpinions(query.originConversationId))
      .map(({ state, at, ...asked }) => ({
        ...asked, status: statusOf[state], mode: 'consult', updatedAt: at, origin: { conversationId: query.originConversationId },
      }))),
    on('POST', '/v1/meetings/consult', async ({ body }) => {
      const { conversationId, upToMessageId, ask: question, participants } = await body<{
        conversationId: string; upToMessageId: string; ask?: string; participants?: Array<{ name: string; modelId: string }>;
      }>();
      await api.askAnotherAi(conversationId, upToMessageId, {
        question, answerers: participants?.map(({ modelId: id, name }) => ({ kind: 'ai', id, name })),
      });
      return { meeting: {} };
    }),
    on('GET', meeting, async ({ ids: [id] }) => ({ meeting: await api.meeting(id) })),
    on('POST', `${meeting}/resume`, async ({ ids: [id], body }) => api.goOnWithMeeting(id, (await body<{ maxRounds?: number }>()).maxRounds)),
    on('POST', `${meeting}/interventions`, async ({ ids: [id], body }) => api.askMeeting(id, await body<MeetingWish>())),
    on('GET', `${meeting}/private-notes`, async ({ ids: [id] }) => ({ notes: await api.notesOfMeeting(id) })),
    on('GET', `${meeting}/teams`, async ({ ids: [id] }) => ({ teams: await api.teamsOfMeeting(id) })),
    on('POST', `${meeting}/cancel`, async ({ ids: [id] }) => ({ meeting: await api.actOnSecondOpinion(id, 'stop') })),
    on('PUT', '/api/uploads/([^/]+)', async ({ ids: [id], query, request }) => {
      let end = Number(query.offset);
      for await (const piece of request) end += (piece as Buffer).length;
      const received = Math.max(end, arrived.get(id) ?? 0);
      arrived.set(id, received);
      return { received };
    }),
    on('PUT', '/api/chat/attachments/([^/]+)', ({ ids: [id], query }) =>
      api.uploadFile({ id, name: query.name, type: query.type }, { size: arrived.get(id) ?? 0 } as Blob, {
        signal: new AbortController().signal, onProgress: () => undefined,
      })),
    ...Object.entries(others).map(([address, answer]) => {
      const [method, path] = address.split(' ');
      return on(method, path, async ({ body }) => answer(method === 'POST' ? await body() : undefined));
    }),
  ];
}

/** The words that say how far the stream is have one number for each chat on it. */
function onSharedStream({ type, data }: Extract<ChatPageWord, { type: 'hello' | 'ping' }>, id: string | undefined): SharedPageWord {
  const { chat, ...from } = data.from;
  return { type, data: { ...data, from: { ...from, chats: id !== undefined && chat !== undefined ? { [id]: chat } : {} } } } as SharedPageWord;
}

/** Everything the chat page asks for comes from `api`, through real requests. `others`: what other parts of FLUJO answer. */
export async function serveChatPage(api: ChatPageApi, others = installation) {
  const arrived = new Map<string, number>();
  const known = routes(api, arrived, others);

  const stream = (request: ChatPageStreamRequest, response: ServerResponse) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const say = (word: SharedPageWord) => response.write(`event: ${word.type}\ndata: ${JSON.stringify(word.data)}\n\n`);
    response.on('close', api.stream(() => request, {
      onWord: word => say(word.type === 'hello' || word.type === 'ping' ? onSharedStream(word, request.chat) : word),
      onLost: () => response.end(),
    }));
  };
  const numbers = (query: Record<string, string>): ChatPageStreamRequest => ({
    chat: query.chat,
    ...Object.fromEntries(['list', 'matters', 'from'].flatMap(name => query[name] ? [[name, Number(query[name])]] : [])),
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
    Promise.resolve({ ids: found.ids, query, request, body: <Body>() => json(request) as Promise<Body> }).then(found.answer).then(
      (answer = {}) => say(200, answer),
      (error: Error & { status?: number }) => say(error.status ?? 500, { error: error.message }),
    );
  });
  await new Promise<void>(resolve => { http.listen(0, '127.0.0.1', resolve); });
  const { port } = http.address() as AddressInfo;

  const chats = [
    '/v1/chat/', '/v1/meetings', '/api/ultrateam', '/api/needs-you', '/api/uploads/', '/api/chat/attachments/',
    '/api/reference-search/files',
  ];
  const isOfChats = ({ pathname, searchParams }: URL) =>
    searchParams.get('changes') !== 'only' && chats.some(path => pathname.startsWith(path));
  const paths = new Set(Object.keys(others).map(address => address.split(' ')[1]));
  return {
    /** How much of each uploaded file is here. */
    arrived: arrived as ReadonlyMap<string, number>,
    /** Everything the chat page asks for in this window comes from here. */
    async use(page: Page) {
      await page.context().route(url => isOfChats(url) || paths.has(url.pathname), async route => {
        const url = new URL(route.request().url());
        if (isOfChats(url) || `${route.request().method()} ${url.pathname}` in others) {
          const there = { url: `http://127.0.0.1:${port}${url.pathname}${url.search}` };
          // A page that is being left cannot be asked any more; it was connected, or it could not go anywhere.
          const isConnected = () => route.request().frame().evaluate(() => navigator.onLine).catch(() => true);
          if (route.request().method() === 'GET') await route.continue(there);
          else if (await isConnected()) {
            await route.fetch(there).then(response => route.fulfill({ response }), () => route.abort('connectionreset'));
          } else await route.abort('internetdisconnected');
        } else await route.fallback();
      });
    },
    async close() {
      http.closeAllConnections();
      await new Promise(resolve => { http.close(resolve); });
    },
  };
}

/** The stand-in server of the chat page, so that a browser can use it. */
export async function startChatStandIn() {
  const server = new StandInServer();
  const network = new StandInNetwork(server);
  return { server, network, ...await serveChatPage(network.api()) };
}
