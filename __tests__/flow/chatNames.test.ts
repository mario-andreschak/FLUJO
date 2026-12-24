/**
 * A chat's name says what it is about: the first words of the first message as
 * soon as it is sent, then once the name that the answering AI gives it, never
 * against the person's own name.
 *
 * Real runs: runFlow, the nodes, the OpenAI adapter, storage, the chat list and
 * the PATCH route run for real against a loopback provider.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NextRequest } from 'next/server';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { SharedState } from '@/backend/execution/flow/types';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: jest.fn(() => null) }));
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async () => null, loadFlows: async () => [] },
}));
let mockModel: Model;
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async () => mockModel,
    loadModels: async () => [mockModel],
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
const mockPlanNearlyUsedUp = jest.fn(async () => false);
jest.mock('@/backend/services/model/allowance', () => ({ isPlanNearlyUsedUp: () => mockPlanNearlyUsedUp() }));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { runFlow } from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { readChatList } from '@/backend/execution/flow/conversationList';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { PATCH } from '@/app/v1/chat/conversations/[conversationId]/route';

jest.setTimeout(30_000);

const MESSAGE = 'Ich möchte im Garten Tomaten anbauen, was muss ich im Frühling zuerst tun und was später?';
const FIRST_WORDS = 'Ich möchte im Garten Tomaten anbauen, was muss ich im…';

type Request = { model: string; tools?: unknown[]; reasoning_effort?: string; stream?: boolean; messages: Array<{ role: string; content: string }> };
let server: Server;
let answers: Request[] = [];
let questionsForAName: Request[] = [];
let nameReply: () => Promise<string> = async () => 'Tomaten im Garten anbauen';
let whileAnswering: () => Promise<void> = async () => {};

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

const flow = {
  id: 'names', name: 'names',
  nodes: [node('start', 'start'), node('process', 'process', { boundModel: 'answering-ai', promptTemplate: 'Help.' })],
  edges: [{ id: 'e', source: 'start', target: 'process', data: { edgeType: 'standard' } }],
} as unknown as Flow;

async function openChat(id: string, title = 'Neue Unterhaltung', source: SharedState['source'] = 'chat'): Promise<void> {
  await saveItem(`conversations/${id}` as StorageKey, {
    conversationId: id, title, source, flowId: flow.id, flowSnapshot: flow, messages: [], createdAt: 1, updatedAt: 1,
    trackingInfo: { executionId: id, startTime: 1, nodeExecutionTracker: [] },
  } as unknown as SharedState);
}

const send = (conversationId: string, content: unknown = MESSAGE, from: { source?: 'chat' | 'api'; flujo?: boolean } = {}) => runFlow({
  conversationId, messages: [{ role: 'user', content }] as never, resumeAsNewTurn: true, source: 'chat', mode: 'conversation', flujo: true, userTurn: true, ...from,
});
const saved = (id: string) => loadItem<SharedState | undefined>(`conversations/${id}` as StorageKey, undefined);
const titleInList = async (id: string) => {
  const { groups, rows } = await readChatList({}, { limit: 50 }, true);
  return [...groups.needsYou, ...groups.working, ...rows].find(row => row.id === id)?.title;
};
const rename = (id: string, title: string) => PATCH(new NextRequest(`http://localhost/v1/chat/conversations/${id}`, {
  method: 'PATCH', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify({ title }),
}), { params: Promise.resolve({ conversationId: id }) });
const namingIsOver = () => waitUntil(
  () => !(globalThis as { __flujoChatsBeingNamed?: Map<string, unknown> }).__flujoChatsBeingNamed?.size, { waitingFor: 'the AI to name the chat' });

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Request;
      const isQuestion = body.messages[0]?.content === CHAT_NAME_INSTRUCTION;
      (isQuestion ? questionsForAName : answers).push(body);
      try {
        if (!isQuestion) await whileAnswering();
        const content = isQuestion ? await nameReply() : 'Zuerst säst du die Tomaten drinnen aus.';
        const completion = { id: 'c', created: 1, model: body.model };
        if (body.stream) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
            ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, finish_reason, delta }] })}\n\n`;
          response.end(`${chunk({ role: 'assistant', content }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`);
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ...completion, object: 'chat.completion',
          choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content, refusal: null } }] }));
      } catch (error) {
        response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: String(error) } }));
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  mockModel = {
    id: 'answering-ai', name: 'gpt-names', provider: 'openai', adapter: 'openai', ApiKey: '', reasoningEffort: 'high',
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  } as Model;
  await saveItem(StorageKey.MODELS, [mockModel, { ...mockModel, id: 'ai-elsewhere', adapter: 'fleet' }]);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

beforeEach(() => {
  answers = [];
  questionsForAName = [];
  nameReply = async () => 'Tomaten im Garten anbauen';
  whileAnswering = async () => {};
  mockPlanNearlyUsedUp.mockResolvedValue(false);
  FlowExecutor.clearFlowCache();
});

afterEach(async () => {
  await namingIsOver();
  FlowExecutor.conversationStates.clear();
});

it('has the first words as its name while the AI still works, then the name that this AI gives it, once', async () => {
  await openChat('garden');
  let nameWhileAnswering: string | undefined;
  whileAnswering = async () => { nameWhileAnswering = await titleInList('garden'); };

  expect((await send('garden')).status).toBe('completed');
  expect(nameWhileAnswering).toBe(FIRST_WORDS);
  const afterTheAnswer = (await saved('garden'))?.updatedAt;
  await namingIsOver();

  expect(await titleInList('garden')).toBe('Tomaten im Garten anbauen');
  expect(await saved('garden')).toMatchObject({ title: 'Tomaten im Garten anbauen', updatedAt: afterTheAnswer });
  expect(JSON.stringify(await saved('garden'))).not.toContain('You name chats');

  const [question] = questionsForAName;
  expect(question).toMatchObject({ model: 'gpt-names', reasoning_effort: 'low' });
  expect(question.tools ?? []).toEqual([]);
  expect(question.messages.at(-1)?.content).toContain(MESSAGE);
  expect(question.messages.at(-1)?.content).toContain('Zuerst säst du die Tomaten drinnen aus.');
  expect(answers[0].reasoning_effort).toBe('high');

  await send('garden', 'Und wie gieße ich sie?');
  await namingIsOver();
  expect(questionsForAName).toHaveLength(1);
  expect(await titleInList('garden')).toBe('Tomaten im Garten anbauen');
});

it('names a chat that begins with a picture and words, and one that begins with a picture alone', async () => {
  const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } };
  nameReply = async () => 'nothing\nusable';
  await openChat('picture-and-words');
  await send('picture-and-words', [{ type: 'text', text: 'Welche Blume ist das?' }, picture]);
  await namingIsOver();
  expect((await saved('picture-and-words'))?.title).toBe('Welche Blume ist das?');

  nameReply = async () => 'Blaue Blume bestimmen';
  await openChat('picture');
  await send('picture', [picture]);
  await namingIsOver();
  expect((await saved('picture'))?.title).toBe('Blaue Blume bestimmen');
});

it('keeps the name of a person who renames the chat while the AI works, and the rename does not wait for the run', async () => {
  await openChat('renamed-early');
  let renamed: Response | undefined;
  whileAnswering = async () => { renamed = await rename('renamed-early', 'Mein Beet'); };

  await send('renamed-early');
  await namingIsOver();

  expect(renamed?.status).toBe(200);
  expect(await renamed!.json()).toMatchObject({ title: 'Mein Beet', status: 'running' });
  expect((await saved('renamed-early'))?.title).toBe('Mein Beet');
  expect(questionsForAName).toHaveLength(0);
});

it('keeps the name of a person who renames the chat while the AI looks for one', async () => {
  await openChat('renamed-late');
  nameReply = async () => { await rename('renamed-late', 'Mein Beet'); return 'Tomaten im Garten anbauen'; };
  await send('renamed-late');
  await namingIsOver();
  expect(questionsForAName).toHaveLength(1);
  expect((await saved('renamed-late'))?.title).toBe('Mein Beet');

  await send('renamed-late', 'Und wie gieße ich sie?');
  await namingIsOver();
  expect(questionsForAName).toHaveLength(1);
});

it('takes the name into a run that has started meanwhile', async () => {
  await openChat('next-message');
  let giveName!: () => void;
  nameReply = () => new Promise(resolve => { giveName = () => resolve('Tomaten im Garten anbauen'); });
  await send('next-message');
  await waitUntil(() => questionsForAName.length === 1, { waitingFor: 'the question for a name' });

  let nameDuringTheRun: string | undefined;
  whileAnswering = async () => {
    giveName();
    await namingIsOver();
    nameDuringTheRun = await titleInList('next-message');
  };
  await send('next-message', 'Und wie gieße ich sie?');
  expect(nameDuringTheRun).toBe('Tomaten im Garten anbauen');
  expect((await saved('next-message'))?.title).toBe('Tomaten im Garten anbauen');
});

it('keeps the first words when the AI cannot be asked, and asks again after the next answer', async () => {
  await openChat('later');
  nameReply = async () => { throw new Error('not now'); };
  await send('later');
  await namingIsOver();
  expect((await saved('later'))?.title).toBe(FIRST_WORDS);

  const asked = questionsForAName.length;
  mockPlanNearlyUsedUp.mockResolvedValue(true);
  await send('later', 'Und wie gieße ich sie?');
  await namingIsOver();
  expect(questionsForAName).toHaveLength(asked);

  mockPlanNearlyUsedUp.mockResolvedValue(false);
  nameReply = async () => '„Tomaten im Garten anbauen“.';
  await send('later', 'Und wann ernte ich?');
  await namingIsOver();
  expect((await saved('later'))?.title).toBe('Tomaten im Garten anbauen');
});

it('keeps the first words for good when the AI replies with something else than a name', async () => {
  await openChat('chatty');
  nameReply = async () => 'Gerne! Hier ist ein Vorschlag, wie du deinen Chat über Tomaten im Garten nennen könntest';
  await send('chatty');
  await namingIsOver();
  await send('chatty', 'Und wie gieße ich sie?');
  await namingIsOver();
  expect(questionsForAName).toHaveLength(1);
  expect((await saved('chatty'))?.title).toBe(FIRST_WORDS);
});

it('asks for no name for a chat that has one, or that another program started', async () => {
  await openChat('titled', 'Beetplan');
  await openChat('from-a-program', 'Neue Unterhaltung', 'api');
  await send('titled');
  await send('from-a-program', MESSAGE, { source: 'api' });
  await openChat('from-another-app');
  await send('from-another-app', MESSAGE, { flujo: false });
  await namingIsOver();
  expect(questionsForAName).toHaveLength(0);
  expect((await saved('titled'))?.title).toBe('Beetplan');
  expect((await saved('from-a-program'))?.title).toBe(FIRST_WORDS);
  expect((await saved('from-another-app'))?.title).toBe(FIRST_WORDS);
});

it('does not start a chat on another machine only to name this one', async () => {
  const { nameChatByItsAi } = await import('@/backend/execution/flow/chatName');
  await openChat('elsewhere', FIRST_WORDS);
  const state = { ...(await saved('elsewhere'))!, firstWordsTitle: FIRST_WORDS, status: 'completed' as const, modelsUsed: ['ai-elsewhere'] };
  await saveItem('conversations/elsewhere' as StorageKey, state);
  nameChatByItsAi(state);
  await namingIsOver();
  expect(questionsForAName).toHaveLength(0);
  expect((await saved('elsewhere'))?.title).toBe(FIRST_WORDS);
});
