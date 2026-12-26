/** An agent is called what the person or the AI called it, wherever it is made, and is found by that name. */
import { randomUUID } from 'node:crypto';
import { flowService } from '@/backend/services/flow';
import { createModelAgent } from '@/backend/services/flow/modelAgent';
import { internalCallTool } from '@/backend/services/mcp/internalTools';
import { flowApiName } from '@/shared/types/flow/apiName';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { makeLocalRequest } from '../utils/localRequest';

const LONG = `Weekly summary ${'of everything that happened '.repeat(12)}🌅`.trim();
const NAMES = ['Rezepte für Köche', '朝の挨拶を書く人', 'नमस्ते लेखक', '🍓 Fruit asker: what (and why)?', LONG];

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(120_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.saveAgent('first', 'one', 'I greet.');
});
afterAll(() => chats.stop());

const tool = async (name: string, args: Record<string, unknown>) => {
  const { content, isError } = await internalCallTool({} as Parameters<typeof internalCallTool>[0], name, args);
  const text = (content[0] as { text: string }).text;
  return { isError, text, answer: text.startsWith('{') ? JSON.parse(text) as Record<string, unknown> : {} };
};

const ways: Array<[string, (name: string) => Promise<string>]> = [
  ['"Save as agent"', async name => {
    const chat = randomUUID();
    await chats.newChat(chat);
    await chats.setup(chat, { answerer: { kind: 'ai', id: 'one' } });
    const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/save-as-agent/route');
    const response = await POST(makeLocalRequest({ body: { name } }), { params: Promise.resolve({ conversationId: chat }) });
    return (await response.json()).agent.id as string;
  }],
  ['an agent made of an AI', async name => {
    const made = await createModelAgent({ creationId: randomUUID(), modelId: 'one', name });
    if (!made.success) throw new Error(made.error);
    return made.flowId;
  }],
  ['FLUJO\'s own tool, guided', async name =>
    (await tool('create_flow', { spec: { name, goal: 'Greet', steps: [{ id: 'greet', task: 'Say hello', model: 'one' }] } })).answer.flowId as string],
  ['FLUJO\'s own tool, in full', async name => (await tool('create_flow', { spec: {
    name,
    nodes: [{ key: 'a', type: 'start' }, { key: 'b', type: 'process', model: 'one', prompt: 'Say hello' }, { key: 'c', type: 'finish' }],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
  } })).answer.flowId as string],
];

describe.each(ways)('%s', (_way, make) => {
  it('keeps the name as it was given', async () => {
    for (const name of NAMES) {
      const id = await make(`  ${name} `);
      expect((await flowService.getFlow(id))?.name).toBe(name.normalize('NFC'));
      await flowService.deleteFlow(id);
    }
  });

  it('may give the same name twice, and programs reach each one', async () => {
    const [first, second] = [await make('Köche'), await make('Köche')];
    const flows = await Promise.all([first, second].map(async id => (await flowService.getFlow(id))!));
    expect(flows.map(flow => [flow.name, flowApiName(flow)])).toEqual([['Köche', 'Köche'], ['Köche', 'Köche-2']]);
    for (const id of [first, second]) await flowService.deleteFlow(id);
  });
});

it('FLUJO\'s own tools find an agent by its name, its name for programs and its id, and otherwise say which ones come close', async () => {
  const { answer } = await tool('create_flow', { spec: { name: 'Good Morning Writer', goal: 'Greet', steps: [{ id: 'greet', task: 'Say hello', model: 'one' }] } });
  for (const flow of ['good morning writer', 'flow-Good Morning Writer', answer.flowId]) {
    expect((await tool('read_flow', { flow })).answer).toMatchObject({ id: answer.flowId, name: 'Good Morning Writer' });
  }
  for (const [name, args] of [['read_flow', { flow: 'Good_Morning_Writer' }], ['create_planned_execution', { name: 'Daily', flow: 'morning writer', cron: '0 8 * * 1-5' }]] as const) {
    const unknown = await tool(name, args);
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('The closest names: \\"Good Morning Writer\\".');
  }
  expect((await tool('read_flow', { flow: 'Zzz' })).text).not.toContain('closest');
});

it('an agent may be made with the name of one it asks for help', async () => {
  const step = (flow: string) => ({ name: 'Research', goal: 'Find out', steps: [{ id: 'ask', task: 'Ask', flow }] });
  const { answer: old } = await tool('create_flow', { spec: { ...step(''), steps: [{ id: 'ask', task: 'Ask', model: 'one' }] } });
  const { answer: made } = await tool('create_flow', { spec: step('Research') });
  expect(made).toMatchObject({ saved: true, flowName: 'Research' });
  expect((await flowService.getFlow(made.flowId as string))?.nodes.find(({ type }) => type === 'subflow')?.data.properties?.subflowId).toBe(old.flowId);
});
