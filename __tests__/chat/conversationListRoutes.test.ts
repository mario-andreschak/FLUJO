/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { pageBuild } from '@/backend/services/newVersions/installation';
import type { SharedState } from '@/backend/execution/flow/types';
import { createChatPageApi } from '@/frontend/chat/api';
import type { ChangeAnswer, ChatPageWord, ConversationListItem } from '@/shared/types/chatPage';
import { chatState, inDb, newChatFolder, putChatFile, removeChatFolder, saveChat, startServer, type ChatServer } from '../helpers/chatServer';
import { waitUntil } from '../helpers/waitFor';
import { installOwnerFixture } from '../utils/ownerFixture';

let mockRowsBreak = false;
jest.mock('@/backend/execution/flow/conversationList', () => {
  const list = jest.requireActual<typeof import('@/backend/execution/flow/conversationList')>('@/backend/execution/flow/conversationList');
  return {
    ...list,
    rowMaker: (...args: Parameters<typeof list.rowMaker>) => {
      if (mockRowsBreak) throw new Error('broken');
      return list.rowMaker(...args);
    },
  };
});

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
const route = (name: string) => jest.requireActual<Record<string, Handler>>(`@/app/v1/chat/${name}/route`);

let server: ChatServer;
let owner: Awaited<ReturnType<typeof installOwnerFixture>> | undefined;
let remote = false;
const closing: Array<() => void> = [];

function request(name: string, method: string, body?: unknown, search = '', signal?: AbortSignal) {
  const host = remote ? 'desk.example' : 'localhost';
  return new NextRequest(`http://${host}/v1/chat/${name}${search}`, {
    method, signal, headers: { host, 'content-type': 'application/json', ...owner?.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  } as never);
}
async function call(name: string, method: string, body?: unknown, search = '') {
  const id = /conversations\/(chat-\w+)/.exec(name)?.[1] ?? '';
  const file = id ? name.replace(id, '[conversationId]') : name;
  const response = await route(file)[method](request(name, method, body, search), { params: Promise.resolve({ conversationId: id }) });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : undefined };
}
const listed = async (search = '') => {
  const { json } = await call('conversations/list', 'GET', undefined, search);
  return [...Object.values(json.groups).flat(), ...json.rows].map((row: ConversationListItem) => row.id).sort();
};
const remove = (body: unknown) => call('conversations/delete', 'POST', body);

beforeEach(async () => {
  await newChatFolder();
  remote = false;
  mockRowsBreak = false;
  server = startServer();
});
afterEach(async () => {
  closing.splice(0).forEach(close => close());
  delete process.env.FLUJO_EXPOSURE_MODE;
  await owner?.restore();
  owner = undefined;
  jest.restoreAllMocks();
  await jest.requireActual<typeof import('@/backend/execution/flow/conversationSearchWorker')>('@/backend/execution/flow/conversationSearchWorker')
    .closeConversationSearch();
  await removeChatFolder();
});

function atThisMachine() {
  delete process.env.FLUJO_EXPOSURE_MODE;
  remote = false;
}
async function fromAnotherMachine() {
  process.env.FLUJO_EXPOSURE_MODE = 'public';
  owner ??= await installOwnerFixture();
  remote = true;
}

describe('deleting and bringing back', () => {
  it('can be undone with the ids it answers', async () => {
    for (const id of ['chat-a', 'chat-b', 'chat-c']) await saveChat(server, id, { title: id === 'chat-c' ? 'Letter' : 'Garden' });
    await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a' });
    const { json } = await remove({ filter: { view: 'active', q: 'garden' } });
    expect(json.deleted.sort()).toEqual(['chat-a', 'chat-b', 'chat-helper']);
    expect(json).toMatchObject({ kept: [], at: { list: server.index.touchConversationsInIndex([]) } });
    expect(await listed()).toEqual(['chat-c']);
    expect(await listed('?view=deleted')).toEqual(['chat-a', 'chat-b']);
    expect(await call('conversations/restore', 'POST', { ids: json.deleted })).toMatchObject({ status: 200 });
    expect(await listed()).toEqual(['chat-a', 'chat-b', 'chat-c']);
  });

  it('has what was deleted last on top, whatever a chat waits for or was pinned', async () => {
    const asks = { status: 'awaiting_tool_approval', pendingToolCalls: [{ id: 'call', type: 'function', function: { name: 'tool', arguments: '{}' } }] } as Partial<SharedState>;
    await saveChat(server, 'chat-a', { ...asks, lastUserMessageAt: 9_000 });
    await saveChat(server, 'chat-b', { lastUserMessageAt: 8_000 });
    await saveChat(server, 'chat-c', { lastUserMessageAt: 1_000 });
    await call('conversations/marks', 'PATCH', { updates: [{ id: 'chat-b', marks: { pinned: true } }] });
    const at = jest.spyOn(Date, 'now');
    for (const [index, id] of ['chat-a', 'chat-b', 'chat-c'].entries()) {
      at.mockReturnValue(1_900_000_000_000 + index * 1_000);
      await remove({ ids: [id] });
    }
    at.mockRestore();
    const first = (await call('conversations/list', 'GET', undefined, '?view=deleted&limit=2')).json;
    expect([first.groups.needsYou, first.rows.map(({ id }: ConversationListItem) => id)]).toEqual([[], ['chat-c', 'chat-b']]);
    const next = (await call('conversations/list', 'GET', undefined, `?view=deleted&limit=2&cursor=${first.nextCursor}`)).json;
    expect(next.rows.map(({ id }: ConversationListItem) => id)).toEqual(['chat-a']);
  });

  it('can be undone while the deletion is still going on', async () => {
    await saveChat(server, 'chat-a');
    let goOn!: () => void;
    const held = new Promise<void>(resolve => { goOn = resolve; });
    const rename = fs.rename.bind(fs);
    const moving = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => { await held; await rename(from, to); });
    const deletion = remove({ ids: ['chat-a'] });
    await waitUntil(() => moving.mock.calls.length > 0);
    const back = call('conversations/restore', 'POST', { ids: ['chat-a'] });
    goOn();
    expect([(await deletion).status, (await back).status]).toEqual([200, 200]);
    expect(await listed()).toEqual(['chat-a']);
  });

  it.each([
    {}, { filter: {} }, { filter: null }, { filter: { agent: 'agent' } }, { filter: { view: 'everything' } },
    { filter: { view: 'active', stat: 'done' } }, { filter: { view: 'active', state: 'finished' } }, { filter: { view: 'active', from: '5' } },
    { ids: [] }, { ids: ['../x'] }, { ids: ['chat-a'], filter: { view: 'active' } }, [],
  ])('deletes nothing for %j', async body => {
    await saveChat(server, 'chat-a');
    expect((await remove(body)).status).toBe(400);
    expect(await listed()).toEqual(['chat-a']);
  });

  it('leaves out what is not a chat and does the rest', async () => {
    for (const id of ['chat-a', 'chat-b']) await saveChat(server, id);
    const { status, json } = await remove({ ids: ['missing~agent:one', 'chat-a', 7, 'chat-b'] });
    expect([status, json.deleted.sort(), json.kept.map(({ id }: { id: string }) => id)]).toEqual([200, ['chat-a', 'chat-b'], ['missing~agent:one', '7']]);
    expect(await call('conversations/restore', 'POST', { ids: ['missing~agent:one', 'chat-a'] })).toMatchObject({ status: 200, json: { restored: ['chat-a'] } });
    expect(await call('conversations/marks', 'PATCH', { updates: [{ id: '../x', marks: { pinned: true } }, { id: 'chat-a', marks: { pinned: true } }] })).toMatchObject({ status: 200 });
    expect((await call('conversations/list', 'GET')).json.rows).toEqual([expect.objectContaining({ id: 'chat-a', pinned: true })]);
  });

  it('says all chats of a list, however many the page has loaded', async () => {
    for (const id of ['chat-a', 'chat-b', 'chat-c']) await saveChat(server, id, { title: id === 'chat-c' ? 'Other' : 'Garden' });
    await saveChat(server, 'chat-helper', { title: 'Garden help', parentConversationId: 'chat-a' });
    expect((await call('conversations/ids', 'GET')).json.ids.sort()).toEqual(['chat-a', 'chat-b', 'chat-c']);
    expect((await call('conversations/ids', 'GET', undefined, '?q=garden')).json.ids.sort()).toEqual(['chat-a', 'chat-b']);
    expect((await call('conversations/ids', 'GET', undefined, '?view=nothing')).status).toBe(400);
  });

  it('empties the trash for good and never touches a chat that is there', async () => {
    for (const id of ['chat-a', 'chat-b']) await saveChat(server, id);
    await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a' });
    await remove({ ids: ['chat-a'] });
    const { status, json } = await remove({ filter: { view: 'deleted' } });
    expect([status, json.deleted.sort()]).toEqual([200, ['chat-a', 'chat-helper']]);
    expect([await listed(), await listed('?view=deleted')]).toEqual([['chat-b'], []]);
    expect(await fs.readdir(inDb('conversation-trash'))).toEqual([]);
    expect((await call('conversations/restore', 'POST', { ids: ['chat-a'] })).status).toBe(404);
  });

  it('deletes single chats of the trash for good, and only those', async () => {
    for (const id of ['chat-a', 'chat-b', 'chat-c']) await saveChat(server, id);
    await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a' });
    await remove({ ids: ['chat-a', 'chat-b'] });
    const { status, json } = await remove({ ids: ['chat-a', 'chat-c'], forGood: true });
    expect([status, json.deleted.sort()]).toEqual([200, ['chat-a', 'chat-helper']]);
    expect([await listed(), await listed('?view=deleted')]).toEqual([['chat-c'], ['chat-b']]);
    expect((await remove({ ids: ['chat-a'], forGood: true })).status).toBe(200);
  });

  it('works the same for one chat by its own address, and moves it to the trash', async () => {
    for (const id of ['chat-a', 'chat-b', 'chat-c']) await saveChat(server, id);
    expect((await call('conversations/chat-a', 'DELETE')).status).toBe(204);
    expect((await call('conversations/chat-a', 'DELETE')).status).toBe(204);
    expect((await call('conversations', 'DELETE', { ids: ['chat-b', '../x'] })).json).toMatchObject({ deleted: 1, errors: 1 });
    expect([await listed(), await listed('?view=deleted')]).toEqual([['chat-c'], ['chat-a', 'chat-b']]);
  });
});

it('says what the chats can be filtered by, and gives the ones with helpers', async () => {
  const { addProject, bindChatProject } = jest.requireActual<typeof import('@/backend/services/projects/projectStore')>(
    '@/backend/services/projects/projectStore');
  const folders = [inDb('one', 'shop'), inDb('two', 'shop')];
  for (const [index, folder] of folders.entries()) {
    await fs.mkdir(folder, { recursive: true });
    await bindChatProject(['chat-a', 'chat-b'][index], await addProject(folder));
  }
  await saveChat(server, 'chat-a', { flowId: 'f', flowSnapshot: { id: 'f', name: 'Gardener', nodes: [], edges: [] }} as never);
  await saveChat(server, 'chat-b');
  await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a', statisticsFlowName: 'Digger', flowId: 'd' } as never);
  for (const id of ['chat-a', 'chat-b']) await server.index.refreshConversationInIndex(id);
  await remove({ ids: ['chat-b'] });
  const { json } = await call('conversations/filters', 'GET');
  expect(json).toEqual({
    agent: [{ value: 'Gardener', name: 'Gardener' }],
    ai: [],
    folder: folders.map(value => ({ value, name: 'shop' })),
    machine: [],
  });
  expect(await listed('?only=with-helpers')).toEqual(['chat-a']);
});

it('gives the chats that ended or began to wait in a time, and says how many of each there are', async () => {
  await saveChat(server, 'chat-before', { updatedAt: 1_000 });
  await saveChat(server, 'chat-done', { updatedAt: 3_000 });
  await saveChat(server, 'chat-failed', { updatedAt: 4_000, status: 'error' });
  await saveChat(server, 'chat-after', { updatedAt: 9_000 });
  const { json } = await call('conversations/list', 'GET', undefined, '?newsFrom=1000&newsTo=5000&limit=1');
  expect(json).toMatchObject({ total: 2, news: { finished: 1, waiting: 0, failed: 1 } });
  expect(await listed('?newsFrom=1000&newsTo=5000')).toEqual(['chat-done', 'chat-failed']);
  expect((await call('conversations/list', 'GET', undefined, '?limit=1')).json.news).toBeUndefined();
});

it('keeps the helpers when another program deletes only the chat itself', async () => {
  await saveChat(server, 'chat-a');
  await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a' });
  await call('conversations/chat-a', 'DELETE');
  expect(await listed()).toEqual(['chat-helper']);
  await saveChat(server, 'chat-b');
  await saveChat(server, 'chat-second', { parentConversationId: 'chat-b' });
  await call('conversations', 'DELETE', { ids: ['chat-b'] });
  expect(await listed()).toEqual(['chat-helper', 'chat-second']);
});

describe('the chats of Personas', () => {
  beforeEach(async () => {
    await saveChat(server, 'chat-mine');
    await putChatFile('chat-persona', { personaTargetId: 'p1' });
    await server.index.refreshConversationInIndex('chat-persona');
  });
  const old = async (search: string) => (await call('conversations', 'GET', undefined, search)).json;

  it('are there for the owner of this machine, also in the list for other programs', async () => {
    expect(await listed()).toEqual(['chat-mine', 'chat-persona']);
    expect((await old('?paged=1&limit=10')).items.map((item: { id: string }) => item.id).sort()).toEqual(['chat-mine', 'chat-persona']);
    expect(await old('?presence=1')).toEqual({ count: 2 });
    expect((await remove({ filter: { view: 'active' } })).json.deleted.sort()).toEqual(['chat-mine', 'chat-persona']);
  });

  it('are neither shown to nor deleted by somebody who comes over the network', async () => {
    await fromAnotherMachine();
    expect(await listed()).toEqual(['chat-mine']);
    expect((await old('?paged=1&limit=10')).items.map((item: { id: string }) => item.id)).toEqual(['chat-mine']);
    expect((await remove({ filter: { view: 'active' } })).json.deleted).toEqual(['chat-mine']);
    expect((await remove({ ids: ['chat-persona'] })).status).toBe(409);
    atThisMachine();
    expect(await listed()).toEqual(['chat-persona']);
    await remove({ ids: ['chat-persona'] });
    await fromAnotherMachine();
    expect(await listed('?view=deleted')).toEqual(['chat-mine']);
    expect((await call('conversations/restore', 'POST', { ids: ['chat-persona'] })).status).toBe(404);
  });
});

it('opens a chat with the to-do list of its agent', async () => {
  const todos = [{ id: 'one', content: 'Look at the numbers', status: 'in_progress' as const, createdAt: 1, updatedAt: 2 }];
  await saveChat(server, 'chat-a', { todos });
  await saveChat(server, 'chat-b', { todos: [] });
  expect((await call('conversations/chat-a/open', 'GET')).json.todos).toEqual(todos);
  expect((await call('conversations/chat-b/open', 'GET')).json).not.toHaveProperty('todos');
});

it('says that a sub-agent works while its AI has not said anything yet, and that a cut-off one failed', async () => {
  for (const id of ['chat-turn', 'chat-cut']) {
    await saveChat(server, id, { status: 'running' });
    server.states.getConversationStates().set(id, chatState(id, { status: 'running' }));
  }
  const { registerCancellableRun } = jest.requireActual<typeof import('@/backend/execution/flow/cancellationCoordinator')>('@/backend/execution/flow/cancellationCoordinator');
  const run = await registerCancellableRun({ conversationId: 'chat-turn' });
  const statuses = async () => {
    const { json: page } = await call('conversations/list', 'GET');
    const { json: old } = await call('conversations', 'GET');
    const rows = [...Object.values(page.groups).flat(), ...page.rows] as ConversationListItem[];
    return ['chat-turn', 'chat-cut'].map(id => [rows, old as ConversationListItem[]].map(list => list.find(row => row.id === id)?.status));
  };
  expect(await statuses()).toEqual([['running', 'running'], ['error', 'error']]);
  run.release();
  expect(await statuses()).toEqual([['error', 'error'], ['error', 'error']]);
});

describe('why a chat could not finish', () => {
  const recovery = (classification: string) =>
    ({ version: 1, runId: 'run', attempt: 1, ownerId: 'gone', classification }) as unknown as SharedState['recovery'];
  const reasonOf = async () => {
    const { json } = await call('conversations/list', 'GET');
    const [{ lastError, recovery: known, waitingFor }] = [...Object.values(json.groups).flat(), ...json.rows] as ConversationListItem[];
    return { lastError, classification: known?.classification, waitingFor };
  };
  const clock = { code: 'fleet-problem', problem: 'CLOCK_SKEW', said: 'The clocks differ.' } as const;

  it.each<[string, SharedState['lastError'], string]>([
    ['the AI refused', { message: 'Bad key.', errorClass: 'authentication' }, 'permanent_failure'],
    ['there was no network', { message: 'fetch failed', errorClass: 'network' }, 'retryable_failure'],
    ['the clock of the other computer was wrong', { message: 'The clocks differ.', errorClass: 'authentication', fleet: clock }, 'retryable_failure'],
    ['too much was asked', { message: 'Slow down.', errorClass: 'rate_limit' }, 'retryable_failure'],
    ['a run fell over before its end was noted', { message: 'fetch failed', errorClass: 'network' }, 'running'],
  ])('is said as it was, also after it was opened and after a restart: %s', async (_what, lastError, saved) => {
    await saveChat(server, 'chat-a', { source: 'chat', status: 'error', lastError, recovery: recovery(saved) });
    const reason = { lastError, classification: saved === 'running' ? 'retryable_failure' : saved, waitingFor: 'decision' };
    expect(await reasonOf()).toEqual(reason);
    server = startServer();
    const { json } = await call('conversations/chat-a/open', 'GET');
    expect(json.matters).toEqual([expect.objectContaining({ kind: 'decision', options: expect.objectContaining({ error: lastError }) })]);
    expect(json.matters[0].options.recovery.classification).not.toBe('interrupted');
    expect(await reasonOf()).toEqual(reason);
  });

  it('is the closed FLUJO for work that was under way and is not to go on by itself', async () => {
    await fs.writeFile(inDb('speech_settings.json'), JSON.stringify({ goOnAfterRestart: false }));
    await saveChat(server, 'chat-a', { source: 'chat', status: 'running', recovery: recovery('running') });
    await call('conversations/chat-a/open', 'GET');
    expect(await reasonOf()).toMatchObject({ classification: 'interrupted' });
    server = startServer();
    expect(await reasonOf()).toMatchObject({ classification: 'interrupted' });
  });

  it('is a failure for a helper too, that nobody is asked about', async () => {
    await saveChat(server, 'chat-a', { source: 'schedule', status: 'error', lastError: { message: 'x', errorClass: 'network' }, recovery: recovery('retryable_failure') });
    const { json } = await call('conversations/list', 'GET', undefined, '?state=failed');
    expect(json.rows.map((row: ConversationListItem) => row.id)).toEqual(['chat-a']);
  });
});

it('puts what a helper still asks before the failure of its chat, also when somebody has seen that', async () => {
  const lastError = { message: 'Bad key.', errorClass: 'authentication', occurredAt: 5 } as const;
  await saveChat(server, 'chat-a', { source: 'chat', status: 'error', lastError });
  await saveChat(server, 'chat-helper', {
    parentConversationId: 'chat-a', source: 'subflow', status: 'running',
    pendingInputs: [{ kind: 'question', id: 'q', askedAt: 9, text: 'Which one?', askedBy: { kind: 'model' }, questions: [] }],
  });
  await call('conversations/marks', 'PATCH', { updates: [{ id: 'chat-a', marks: { seenAt: Date.now() } }] });
  const { json } = await call('conversations/list', 'GET');
  expect(json.groups.needsYou).toEqual([expect.objectContaining({ id: 'chat-a', waitingFor: 'question', waitingText: 'Which one?' })]);
});

it('changes marks, and says no to marks it does not know', async () => {
  await saveChat(server, 'chat-a');
  const mark = (body: unknown) => call('conversations/marks', 'PATCH', body);
  expect((await mark({ updates: [{ id: 'chat-a', marks: { pinned: true } }] })).json)
    .toEqual({ at: { list: server.index.touchConversationsInIndex([]) } });
  for (const body of [{}, { updates: [{ id: '../x', marks: {} }] }, { updates: [{ id: `m_${'a'.repeat(26)}`, marks: { seen: 5 } }] }, { updates: [{ id: 'chat-a', marks: { snoozedUntil: 5 } }] }, { updates: [null] }]) {
    expect((await mark(body)).status).toBe(400);
  }
  expect((await call('conversations/list', 'GET')).json.rows).toMatchObject([{ id: 'chat-a', pinned: true }]);
});

it('makes the row of a chat at rest once, until the chat, its marks or its helpers change', async () => {
  for (const id of ['chat-a', 'chat-b', 'chat-c']) await saveChat(server, id);
  const lookedAt = async () => {
    const looks = jest.spyOn(server.states.getConversationStates(), 'get');
    const { rows, groups } = (await call('conversations/list', 'GET')).json;
    const ids = new Set(looks.mock.calls.map(([id]) => id));
    looks.mockRestore();
    return { rows: [...groups.working, ...rows] as ConversationListItem[], ids: [...ids].sort() };
  };
  expect((await lookedAt()).ids).toEqual(['chat-a', 'chat-b', 'chat-c']);
  expect((await lookedAt()).ids).toEqual([]);

  await call('conversations/marks', 'PATCH', { updates: [{ id: 'chat-b', marks: { pinned: true } }] });
  await saveChat(server, 'chat-c', { title: 'Another name' });
  const changed = await lookedAt();
  expect(changed.ids).toEqual(['chat-b', 'chat-c']);
  expect(changed.rows).toContainEqual(expect.objectContaining({ id: 'chat-b', pinned: true }));
  expect(changed.rows).toContainEqual(expect.objectContaining({ id: 'chat-c', title: 'Another name' }));

  await saveChat(server, 'chat-h', { parentConversationId: 'chat-a' });
  expect((await lookedAt()).rows).toContainEqual(expect.objectContaining({ id: 'chat-a', helpers: { total: 1, working: 0, waiting: 0 } }));
});

it('says no to a filter of the list that it does not know', async () => {
  expect((await call('conversations/list', 'GET', undefined, '?view=old')).status).toBe(400);
});

describe('the search', () => {
  const asked = async (name: string, search: string) => {
    let answer = await call(name, 'GET', undefined, search);
    while (answer.json.indexed !== undefined) answer = await call(name, 'GET', undefined, search);
    return answer;
  };
  const messages = (content: string, timestamp: number) => [{ id: 'm1', role: 'user' as const, content, timestamp }];
  beforeEach(async () => {
    await saveChat(server, 'chat-mine', { messages: messages('The walrus sleeps.', 1_600) });
    await putChatFile('chat-persona', { personaTargetId: 'p1', messages: messages('My secret walrus.', 1_500) });
    await server.index.refreshConversationInIndex('chat-persona');
  });

  it('finds what was said in all chats and in one', async () => {
    const { status, json } = await asked('conversations/search', '?q=walrus');
    expect(status).toBe(200);
    expect(json.hits.map(({ chat, hit }: { chat: { id: string }; hit: object }) => [chat.id, hit])).toEqual([
      ['chat-mine', { chat: 'chat-mine', messageId: 'm1', role: 'user', at: 1_600, text: 'The walrus sleeps.' }],
      ['chat-persona', { chat: 'chat-persona', messageId: 'm1', role: 'user', at: 1_500, text: 'My secret walrus.' }],
    ]);
    expect((await asked('conversations/chat-mine/search', '?q=sleeps')).json).toEqual({
      hits: [{ messageId: 'm1', role: 'user', at: 1_600, text: 'The walrus sleeps.' }],
    });
  });

  it('keeps chats of Personas from somebody who comes over the network', async () => {
    await asked('conversations/search', '?q=walrus');
    await fromAnotherMachine();
    expect((await asked('conversations/search', '?q=walrus')).json.hits.map((found: { chat: { id: string } }) => found.chat.id)).toEqual(['chat-mine']);
    expect((await call('conversations/chat-persona/search', 'GET', undefined, '?q=walrus')).status).toBe(404);
    delete process.env.FLUJO_EXPOSURE_MODE;
    expect((await call('conversations/search', 'GET', undefined, '?q=walrus')).status).toBe(403);
    expect((await call('conversations/chat-mine/search', 'GET', undefined, '?q=walrus')).status).toBe(403);
  });

  it('says no to a filter, a place or a page that it does not know, and to a chat that is not there', async () => {
    for (const query of ['?q=walrus&view=old', '?q=walrus&in=pictures', '?q=walrus&cursor=bm8']) {
      expect((await call('conversations/search', 'GET', undefined, query)).status).toBe(400);
    }
    expect((await call('conversations/chat-gone/search', 'GET', undefined, '?q=walrus')).status).toBe(404);
  });
});

it('has the helpers of a chat', async () => {
  await saveChat(server, 'chat-a');
  await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a' });
  expect((await call('conversations/chat-a/helpers', 'GET')).json).toMatchObject({ children: [{ id: 'chat-helper', children: [] }] });
});

it('puts a chat of a backup into the list, also when it was deleted here', async () => {
  await saveChat(server, 'chat-a');
  await remove({ ids: ['chat-a'] });
  const zip = new JSZip();
  zip.file('backup-info.json', '{}');
  zip.file('storage/conversations/chat-a.json', JSON.stringify(chatState('chat-a', { title: 'From the backup' })));
  const form = new FormData();
  form.append('file', new File([await zip.generateAsync({ type: 'arraybuffer' })], 'backup.zip'));
  form.append('selections', JSON.stringify(['chatHistory']));
  const { POST } = jest.requireActual<Record<string, Handler>>('@/app/api/restore/route');
  const response = await POST(new NextRequest('http://localhost/api/restore', { method: 'POST', headers: { host: 'localhost' }, body: form } as never),
    { params: Promise.resolve({}) });
  expect(response.status).toBe(200);
  expect((await call('conversations/list', 'GET')).json.rows).toMatchObject([{ id: 'chat-a', title: 'From the backup' }]);
});

it('understands the requests of the chat page, also when one is made again because its answer was lost', async () => {
  for (let at = 0; at < 5; at += 1) await saveChat(server, `chat-${at}`, { updatedAt: 1_000 + at });
  await saveChat(server, 'chat-helper', { parentConversationId: 'chat-1' });
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const { status, json } = await call(url.pathname.replace('/v1/chat/', ''), init!.method!,
      typeof init!.body === 'string' ? JSON.parse(init!.body) : undefined, url.search);
    return Response.json(json, { status });
  });
  const api = createChatPageApi();
  const ids = async (query: Parameters<typeof api.list>[0]) => (await api.list(query)).rows.map(row => row.id);
  const twice = async <Answer extends ChangeAnswer>(ask: () => Promise<Answer>) => {
    await ask();
    const answer = await ask();
    expect((await api.list({})).version).toBeGreaterThanOrEqual(answer.at.list!);
    return answer;
  };

  const { nextCursor } = await api.list({ limit: 3 });
  expect([...await ids({ limit: 3 }), ...await ids({ limit: 3, cursor: nextCursor })])
    .toEqual(['chat-4', 'chat-3', 'chat-2', 'chat-1', 'chat-0']);
  expect((await api.helpers('chat-1')).map(helper => helper.id)).toEqual(['chat-helper']);
  await twice(() => api.markChats(['chat-0'], { pinned: true }));
  expect((await ids({}))[0]).toBe('chat-0');
  await twice(() => api.markChats(['chat-0'], { pinned: null }));
  expect((await ids({}))[0]).toBe('chat-4');
  expect((await twice(() => api.deleteChats(['chat-3', 'chat-4']))).kept).toEqual([]);
  expect((await ids({ view: 'deleted' })).sort()).toEqual(['chat-3', 'chat-4']);
  await twice(() => api.restoreChats(['chat-3', 'chat-4']));
  expect(await ids({})).toEqual(['chat-4', 'chat-3', 'chat-2', 'chat-1', 'chat-0']);
  const { at } = await twice(() => api.renameChat('chat-0', 'New name'));
  expect(server.index.conversationsChangedSince(at.list!)).toEqual([]);
  expect((await api.list({ q: 'new name' })).rows).toMatchObject([{ id: 'chat-0', title: 'New name' }]);
  await api.deleteChats(['chat-0', 'chat-4']);
  await twice(() => api.emptyTrash({ q: 'new name' }));
  expect(await ids({ view: 'deleted' })).toEqual(['chat-4']);
});

describe('the stream of a window', () => {
  function open(search = '') {
    const abort = new AbortController();
    closing.push(() => abort.abort());
    const words: ChatPageWord[] = [];
    const pings: Array<{ word: ChatPageWord; listTold: number }> = [];
    let listTold = 0;
    const window = { words, pings, controls: 0, close: () => abort.abort(), response: undefined as Response | undefined };
    void (async () => {
      const response = await route('stream').GET(request('stream', 'GET', undefined, search, abort.signal), { params: Promise.resolve({}) });
      window.response = response;
      if (response.status !== 200) return;
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value, { stream: true });
        const frames = text.split('\n\n');
        text = frames.pop()!;
        for (const frame of frames) {
          const type = /^event: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (type === 'flujo-stream-control') window.controls += 1;
          if (type === 'flujo-stream-control' || !type || !data) continue;
          const word = { type, data: JSON.parse(data) } as ChatPageWord;
          if (word.type === 'hello') listTold = word.data.from.list!;
          if (word.type === 'list') listTold = word.data.version;
          if (word.type === 'ping') pings.push({ word, listTold });
          else words.push(word);
        }
      }
    })().catch(() => {});
    return window;
  }
  const lists = (window: ReturnType<typeof open>) =>
    window.words.flatMap(word => (word.type === 'list' ? [word.data] : []));
  const said = (window: ReturnType<typeof open>, count = 1) => waitUntil(() => window.words.length >= count);

  it('begins with who the server is, and tells only the changed chats, together', async () => {
    for (let at = 0; at < 5; at += 1) await saveChat(server, `chat-${at}`);
    const window = open();
    await said(window);
    expect(window.words[0]).toEqual({
      type: 'hello', data: { life: server.index.serverLife, build: pageBuild(), pingEvery: 15_000, now: expect.any(Number), from: { list: server.index.touchConversationsInIndex([]), matters: expect.any(Number), chats: {} } },
    });
    jest.useFakeTimers({ doNotFake: [
      'Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
    ] });
    try {
      await saveChat(server, 'chat-1', { title: 'Again', updatedAt: 9_000 });
      await saveChat(server, 'chat-1', { title: 'And again', updatedAt: 9_001 });
      await saveChat(server, 'chat-new');
      jest.advanceTimersByTime(100);
    } finally {
      jest.useRealTimers();
    }
    await said(window, 2);
    const [change] = lists(window);
    expect(change.rows.map(row => row.id).sort()).toEqual(['chat-1', 'chat-new']);
    expect(change.rows.find(row => row.id === 'chat-1')!.title).toBe('And again');
    expect(change).toMatchObject({ from: (window.words[0].data as { from: { list: number } }).from.list, removed: [], total: 6 });
  });

  it('goes on from the copy a window has, with every chat once and without a gap', async () => {
    await saveChat(server, 'chat-a');
    await saveChat(server, 'chat-b');
    const { version } = (await call('conversations/list', 'GET')).json;
    for (let at = 0; at < 10; at += 1) await saveChat(server, 'chat-a', { updatedAt: 3_000 + at });
    const window = open(`?list=${version}`);
    await said(window, 2);
    expect(window.words[0]).toMatchObject({ type: 'hello', data: { from: { list: version } } });
    expect(lists(window)[0]).toMatchObject({ from: version, rows: [{ id: 'chat-a', updatedAt: 3_009 }], total: 2 });
    await saveChat(server, 'chat-b', { updatedAt: 5_000 });
    await said(window, 3);
    expect(lists(window)[1].from).toBe(lists(window)[0].version);
  });

  it('says with every ping how far it told the window, not how far the list is', async () => {
    jest.useFakeTimers({ doNotFake: [
      'Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout',
    ] });
    try {
      await saveChat(server, 'chat-a');
      const window = open();
      await said(window);
      const begun = (window.words[0].data as { from: { list: number } }).from.list;
      await saveChat(server, 'chat-a', { updatedAt: 9_000 });
      jest.advanceTimersByTime(15_000);
      await said(window, 2);
      const from = (list: number) => ({ type: 'ping', data: { now: expect.any(Number), from: { list, matters: expect.any(Number), chats: {} } } });
      jest.advanceTimersByTime(15_000);
      await waitUntil(() => window.pings.length === 3, { waitingFor: 'the next ping' });
      expect(window.pings.map(({ word }) => word)).toEqual(window.pings.map(({ listTold }) => from(listTold)));
      expect(window.pings.map(({ listTold }) => listTold)).toEqual([begun, expect.any(Number), lists(window)[0].version]);
      expect(lists(window)[0].version).toBeGreaterThan(begun);
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells another machine what waits for a person, without what a Persona asks', async () => {
    const asks = (id: string): Partial<SharedState> => ({
      status: 'awaiting_tool_approval',
      pendingInputs: [{ kind: 'question', id: `question-${id}`, askedAt: 5, askedBy: { kind: 'model' }, text: 'Which colour?', questions: [{ prompt: 'Which colour?', options: ['Blue'] }] }],
    });
    await saveChat(server, 'chat-first', asks('first'));
    await fromAnotherMachine();
    const window = open('?matters=0');
    await said(window);
    await saveChat(server, 'chat-persona', { ...asks('persona'), personaTargetId: 'p1' });
    await saveChat(server, 'chat-second', asks('second'));
    const matters = () => window.words.flatMap(word => (word.type === 'matters' ? [...word.data.opened.map(({ id }) => id), ...word.data.closed] : []));
    await waitUntil(() => matters().includes('chat-second~question-second'), { waitingFor: 'the second question' });
    expect(matters()).toEqual(['chat-second~question-second']);
    expect((await call('conversations/chat-first/open', 'GET')).json.matters).toMatchObject([{ id: 'chat-first~question-first' }]);
  });

  it('begins anew for the copy of another server', async () => {
    await saveChat(server, 'chat-a');
    const window = open('?list=5');
    await said(window);
    expect((window.words[0].data as { from: { list: number } }).from.list).toBe(server.index.touchConversationsInIndex([]));
    expect(window.words).toHaveLength(1);
  });

  it('follows a chat through archive, trash and out of it', async () => {
    await saveChat(server, 'chat-a');
    const window = open();
    await said(window);
    await call('conversations/marks', 'PATCH', { updates: [{ id: 'chat-a', marks: { archivedAt: 5 } }] });
    await said(window, 2);
    expect(lists(window).at(-1)).toMatchObject({ rows: [{ id: 'chat-a', archivedAt: 5 }], total: 0 });
    await remove({ ids: ['chat-a'] });
    await said(window, 3);
    expect(lists(window).at(-1)).toMatchObject({ rows: [{ id: 'chat-a', deletedAt: expect.any(Number) }], removed: [], total: 0 });
    await remove({ filter: { view: 'deleted' } });
    await said(window, 4);
    expect(lists(window).at(-1)).toMatchObject({ rows: [], removed: ['chat-a'], total: 0 });
  });

  it('tells the row of the chat for its helper, and the helper itself to whoever has a chat of the same family open', async () => {
    for (const root of ['chat-a', 'chat-b']) await saveChat(server, root);
    await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a' });
    await saveChat(server, 'chat-helper-of-helper', { parentConversationId: 'chat-helper' });
    const none = open();
    const other = open('?chat=chat-b');
    const family = ['chat-a', 'chat-helper', 'chat-helper-of-helper'].map(chat => open(`?chat=${chat}`));
    await Promise.all([none, other, ...family].map(window => said(window)));
    await saveChat(server, 'chat-helper', { parentConversationId: 'chat-a', updatedAt: 9_000 });
    await Promise.all([none, other, ...family].map(window => said(window, 2)));
    for (const window of [none, other]) expect(lists(window)[0].rows.map(row => row.id)).toEqual(['chat-a']);
    for (const window of family) expect(lists(window)[0].rows.map(row => row.id)).toEqual(['chat-a', 'chat-helper']);
  });

  it('says nothing about chats that this window may not see', async () => {
    await fromAnotherMachine();
    const window = open();
    await said(window);
    await putChatFile('chat-persona', { personaTargetId: 'p1' });
    await server.index.refreshConversationInIndex('chat-persona');
    await saveChat(server, 'chat-mine');
    await said(window, 2);
    expect(JSON.stringify(window.words)).not.toContain('chat-persona');
  });

  it('asks the window to begin again instead of leaving a change out', async () => {
    await saveChat(server, 'chat-a');
    const window = open();
    await said(window);
    mockRowsBreak = true;
    await saveChat(server, 'chat-a', { updatedAt: 9_000 });
    await waitUntil(() => window.controls === 1);
    expect(lists(window)).toEqual([]);
  });

  it('counts among the streams of this server and gives its place back', async () => {
    const { executionStreamAdmission } =
      jest.requireActual<typeof import('@/backend/execution/flow/engine/executionStream')>('@/backend/execution/flow/engine/executionStream');
    const window = open();
    await said(window);
    const places: Array<() => void> = [];
    for (let place = executionStreamAdmission.reserve(); place; place = executionStreamAdmission.reserve()) places.push(place);
    const refused = open();
    await waitUntil(() => refused.response !== undefined);
    expect(refused.response!.status).toBe(503);
    window.close();
    await waitUntil(() => { const place = executionStreamAdmission.reserve(); place?.(); return place !== undefined; });
    places.forEach(place => place());
  });

  it('looks at the changed chat only, in a list of ten thousand', async () => {
    await fs.mkdir(inDb('conversations'), { recursive: true });
    const chats = Array.from({ length: 10_000 }, (_none, at) =>
      [`chat-${at}`, { id: `chat-${at}`, title: `Chat ${at}`, flowId: null, status: 'completed', createdAt: 1, updatedAt: at }, null]);
    await fs.writeFile(inDb('conversation-index.json'), JSON.stringify([{ version: 11 }, ...chats]).replaceAll(',["chat', '\n,["chat').replace(/]$/, '\n]'));
    await saveChat(server, 'chat-77', { status: 'running' });
    const readdir = fs.readdir.bind(fs);
    jest.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
      if (args[0] === inDb('conversations')) throw new Error('The chats of this list have no files.');
      return readdir(...args);
    }) as typeof fs.readdir);
    const window = open();
    await said(window);
    const looked = jest.spyOn(server.states.getConversationStates(), 'get');
    const read = jest.spyOn(fs, 'open');
    for (let at = 0; at < 200; at += 1) {
      server.bus.emit('chat-77', { type: 'tool:call', toolCallId: `t${at}`, name: 'dig', args: '{}' } as never);
    }
    await said(window, 2);
    await waitUntil(() => lists(window).at(-1)!.version === server.index.touchConversationsInIndex([]));
    expect(lists(window).flatMap(list => list.rows.map(row => row.id)).every(id => id === 'chat-77')).toBe(true);
    expect(new Set(looked.mock.calls.map(([id]) => id))).toEqual(new Set(['chat-77']));
    expect(read.mock.calls.filter(([file]) => String(file).includes(`${path.sep}conversations${path.sep}`))).toEqual([]);
  });
});
