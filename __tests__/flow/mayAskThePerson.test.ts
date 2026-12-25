/** Wherever a person sits in the chat, the AI may ask them with a card, however its agent was made; a run nobody watches asks as before. */
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { flowService } from '@/backend/services/flow';
import { DEFAULT_FLUJO_AGENT_ID, buildDefaultFlujoAgent } from '@/backend/services/flow/defaultAgent';
import { internalCallTool } from '@/backend/services/mcp/internalTools';
import type { FlowSpec } from '@/utils/shared/flowSpecCompiler';
import { compileFlowSpec, flowToSpec } from '@/utils/shared/flowSpecCompiler';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/logger', () => ({ ...jest.requireActual('@/utils/logger'), createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(120_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.saveAgent('first', 'one', 'I greet.');
});
beforeEach(() => { chats.asked.length = 0; });
afterAll(() => chats.stop());

const mayAsk = () => chats.asked.at(-1)!.tools.includes('question');
const makeAgent = async (more: object = {}): Promise<string> => {
  const spec = { name: `Fruit ${randomUUID()}`, nodes: [{ key: 's', type: 'start' }, { key: 'p', type: 'process', model: 'one', ...more }, { key: 'f', type: 'finish' }], edges: [{ from: 's', to: 'p' }, { from: 'p', to: 'f' }] };
  const { content } = await internalCallTool({} as Parameters<typeof internalCallTool>[0], 'create_flow', { spec });
  return JSON.parse((content[0] as { text: string }).text).flowId;
};
async function plainChat(): Promise<string> {
  const chat = randomUUID();
  await chats.newChat(chat);
  await chats.setup(chat, { answerer: { kind: 'ai', id: 'one' } });
  return chat;
}
async function chatWith(flowId: string): Promise<string> {
  const chat = randomUUID();
  await chats.newChat(chat, { flowId });
  return chat;
}

it.each<[string, () => Promise<string>]>([
  ['a plain chat', plainChat],
  ['FLUJO', async () => {
    const agent = buildDefaultFlujoAgent();
    agent.nodes = agent.nodes.filter(({ type }) => type !== 'mcp');
    agent.nodes.find(({ type }) => type === 'process')!.data.properties!.boundModel = 'one';
    agent.edges = agent.edges.filter(({ source, target }) => [source, target].every(id => agent.nodes.some(node => node.id === id)));
    expect(await flowService.saveFlow(agent)).toMatchObject({ success: true });
    return chatWith(DEFAULT_FLUJO_AGENT_ID);
  }],
  ['an agent FLUJO made', async () => chatWith(await makeAgent())],
  ['a chat saved as an agent', async () => {
    const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/save-as-agent/route');
    const response = await POST(makeLocalRequest({ body: { name: 'Fruit' } }), { params: Promise.resolve({ conversationId: await plainChat() }) });
    return chatWith((await response.json()).agent.id);
  }],
])('%s may ask, and goes on with the answer', async (_name, makeChat) => {
  const chat = await makeChat();
  chats.toolsToUse = [{ name: 'question', args: { questions: [{ prompt: 'Which fruit?', options: ['Apple', 'Pear'] }] } }];
  const asked = chats.ask(chat, 'Ask me which fruit I like');
  const { openMattersOf } = await import('@/backend/services/pendingInputs/openMatters');
  const { waitUntil } = await import('../helpers/waitFor');
  const matters = async () => (await openMattersOf(chat, async () => new Map() as never)).matters;
  await waitUntil(async () => (await matters()).length === 1, { timeoutMs: 30_000, waitingFor: 'the card' });
  expect(mayAsk()).toBe(true);
  const [{ id, kind }] = await matters();
  expect(kind).toBe('question');
  const { POST } = await import('@/app/api/needs-you/[id]/route');
  expect((await POST(makeLocalRequest({ body: { action: 'answer', answers: [['Pear']] } }), { params: Promise.resolve({ id }) })).status).toBe(200);
  await asked;
  expect(chats.asked.at(-1)!.said).toContain('Pear');
});

it('an agent that may not ask has no card to ask with', async () => {
  await chats.ask(await chatWith(await makeAgent({ allowQuestion: false })), 'Hello');
  expect(mayAsk()).toBe(false);
});

it('a program that uses an agent through /v1 gets no card, because nobody there could answer it', async () => {
  const { POST } = await import('@/app/v1/chat/completions/route');
  const response = await POST(new NextRequest('http://localhost/v1/chat/completions', {
    method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'flow-Agent_first', messages: [{ role: 'user', content: 'Hello' }] }),
  }));
  expect(response.status).toBe(200);
  expect(mayAsk()).toBe(false);
});

it('the AI may ask in the chat of an automation once the person writes there', async () => {
  const flowId = await makeAgent();
  const { conversationId } = await runFlow({ flowId, input: { prompt: 'Hello' }, source: 'schedule' } as never);
  expect(mayAsk()).toBe(false);
  await chats.ask(conversationId, 'Hello again');
  expect(mayAsk()).toBe(true);
});

it.each([[undefined, false], [true, true]])('a run nobody watches asks only where its step says so (%s)', async (allowQuestion, expected) => {
  await runFlow({ flowId: await makeAgent({ allowQuestion }), input: { prompt: 'Hello' }, source: 'schedule', persist: false } as never);
  expect(mayAsk()).toBe(expected);
});

it('the choice survives reading an agent as text and making it again', () => {
  const spec: FlowSpec = { name: 'A', nodes: [{ key: 's', type: 'start' }, { key: 'p', type: 'process', allowQuestion: false }, { key: 'f', type: 'finish' }], edges: [{ from: 's', to: 'p' }, { from: 'p', to: 'f' }] };
  const again = flowToSpec(compileFlowSpec(spec, {}).flow!);
  expect(JSON.stringify(again)).toContain('"allowQuestion":false');
});
