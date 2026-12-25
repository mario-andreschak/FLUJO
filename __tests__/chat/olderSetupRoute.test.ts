/** The PATCH programs already use for who answers, through the same way as the setup of a chat. */
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { getQuickChatModelId } from '@/utils/shared/quickChat';
import { ChatsWithAis } from '../helpers/chatsWithAis';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
const mockQuickChatEnabled = jest.fn(async () => true);
jest.mock('@/backend/services/workspace/modelAccess', () => ({
  ...jest.requireActual('@/backend/services/workspace/modelAccess'), isQuickChatEnabled: () => mockQuickChatEnabled(),
}));
jest.setTimeout(60_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('thinks');
  await chats.connectAi('plain', { provider: 'gemini', name: 'gemini-3-flash-preview' });
  await chats.connectAi('talks-only', { supportsTools: false });
  await chats.saveAgent('first', 'thinks', 'I am the first agent.');
});
afterAll(() => chats.stop());

const stored = (chat: string) => getConversationStates().get(chat)!;
const withAi = async (chat: string, more: Record<string, unknown> = {}) => {
  await chats.newChat(chat);
  const response = await chats.patch(chat, { quickChatModelId: 'thinks', ...more });
  expect(response.status).toBe(200);
  return response.json();
};

it('changes the AI and its settings, says so, and leaves the chat where it is in the list', async () => {
  const summary = await withAi('settings', { modelOverrides: { reasoningEffort: 'high', maxTokens: 4096 } });
  expect(summary).toMatchObject({ quickChatModelId: 'thinks', modelOverrides: { reasoningEffort: 'high', maxTokens: 4096 }, updatedAt: 1 });
  expect(await chats.read('settings')).toMatchObject({
    quickChatModelId: 'thinks', modelOverrides: { reasoningEffort: 'high', maxTokens: 4096 },
    setup: { answerer: { kind: 'ai', id: 'thinks' }, options: { effort: 'high', maxTokens: 4096 } },
  });
  const cleared = await chats.patch('settings', { modelOverrides: null });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).not.toHaveProperty('modelOverrides');
});

it('drops the settings another AI does not have, and changes no saved AI', async () => {
  await withAi('dropped', { modelOverrides: { reasoningEffort: 'high', maxTokens: 4096 } });
  const before = structuredClone(await modelService.loadModels());
  const response = await chats.patch('dropped', { quickChatModelId: 'plain' });
  expect(await response.json()).toMatchObject({ quickChatModelId: 'plain', modelOverrides: { maxTokens: 4096 } });
  expect(await modelService.loadModels()).toEqual(before);
});

it('keeps the instructions of the chat when only its AI changes', async () => {
  await withAi('kept');
  await chats.setup('kept', { instructions: 'Answer in rhyme.' });
  await chats.patch('kept', { quickChatModelId: 'plain' });
  expect((await chats.read('kept')).setup).toMatchObject({ answerer: { id: 'plain' }, instructions: 'Answer in rhyme.' });
});

it('gives a chat to an AI that can use no tools, without any', async () => {
  await withAi('no-tools');
  expect((await chats.patch('no-tools', { quickChatModelId: 'talks-only' })).status).toBe(200);
  await chats.ask('no-tools', 'Hello');
  expect(chats.asked.at(-1)).toMatchObject({ model: 'talks-only', tools: [] });
});

it('answers what it cannot do and changes nothing', async () => {
  await withAi('refused');
  expect((await chats.patch('refused', { quickChatModelId: 'gone' })).status).toBe(400);
  expect((await chats.patch('refused', { modelOverrides: { reasoningEffort: 'not-a-level' } })).status).toBe(400);
  expect(getQuickChatModelId(stored('refused').flowSnapshot)).toBe('thinks');

  await chats.newChat('of-an-agent');
  expect((await chats.patch('of-an-agent', { modelOverrides: { reasoningEffort: 'high' } })).status).toBe(409);
});

it('gives no chat to an AI alone while that is switched off', async () => {
  await withAi('switched-off');
  await chats.newChat('stays-with-agent');
  mockQuickChatEnabled.mockResolvedValue(false);
  try {
    for (const chat of ['switched-off', 'stays-with-agent']) {
      const response = await chats.patch(chat, { quickChatModelId: 'plain' });
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe('quick_chat_disabled');
    }
    expect((await chats.patch('switched-off', { flowId: 'first' })).status).toBe(200);
  } finally {
    mockQuickChatEnabled.mockResolvedValue(true);
  }
});

it('takes the copy and the settings of the AI away when an agent takes over, which then stays the newest', async () => {
  await withAi('to-agent', { modelOverrides: { reasoningEffort: 'high' } });
  const summary = await (await chats.patch('to-agent', { flowId: 'first' })).json();
  expect(summary).toMatchObject({ flowId: 'first' });
  expect(summary).not.toHaveProperty('quickChatModelId');
  expect(summary).not.toHaveProperty('modelOverrides');
  expect(stored('to-agent').flowSnapshot).toBeUndefined();
  await chats.saveAgent('first', 'thinks', 'I was changed.');
  await chats.ask('to-agent', 'Hello');
  expect(chats.asked.at(-1)!.said).toContain('I was changed.');
});

describe('whether the chat asks, changed while it waits for a yes or no', () => {
  const used = () => jest.mocked(mcpService.callTool).mock.calls.map(([, tool]) => tool).filter(tool => ['read', 'send'].includes(tool));
  beforeAll(async () => {
    const agent = await chats.saveAgent('careful', 'thinks', 'Ask before you read.');
    agent.nodes[1].data.properties!.requireApprovalFor = ['read'];
    await flowService.saveFlow(agent);
  });
  beforeEach(() => {
    jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([{ name: 'mail', transport: 'stdio', command: 'mail', args: [], disabled: false }] as never);
    jest.spyOn(mcpService, 'connectServer').mockResolvedValue({ success: true } as never);
    jest.spyOn(mcpService, 'getClient').mockReturnValue({} as never);
    jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: ['read', 'send'].map(name => ({ name, inputSchema: { type: 'object' } })) } as never);
    jest.spyOn(mcpService, 'callTool').mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'done' }] } } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['the setup of the chat', 'the older way'].flatMap(way => [
    ['off, before the yes', way, 'ask', false, false],
    ['off, together with the yes', way, 'ask', false, true],
    ['on, before the yes', way, 'never', true, false],
    ['on, together with the yes', way, 'never', true, true],
  ] as const))('counts for the rest of the answer: %s, through %s', async (_when, way, level, asks, isTogether) => {
    const chat = `${way.replaceAll(' ', '-')}-${asks}-${isTogether}`;
    await chats.newChat(chat, { flowId: 'careful' });
    await chats.setup(chat, { apps: [{ server: 'mail' }], level });
    chats.toolsToUse = ['read', 'send'];
    await chats.ask(chat, 'Read it, then send it.');
    expect((await chats.read(chat)).status).toBe('awaiting_tool_approval');
    expect(used()).toEqual([]);

    if (isTogether) chats.holdAnswers();
    const goesOn = isTogether ? chats.allow(chat) : undefined;
    if (way === 'the older way') expect((await chats.patch(chat, { requireApproval: asks })).status).toBe(200);
    else await chats.setup(chat, { level: asks ? 'ask' : 'never' });
    chats.letAnswer();
    expect((await (goesOn ?? chats.allow(chat))).status).toBe(200);
    await chats.settle();

    expect(await chats.read(chat)).toMatchObject({ status: asks ? 'awaiting_tool_approval' : 'completed', setup: { level: asks ? 'ask' : 'never' } });
    expect(used()).toEqual(asks ? ['read'] : ['read', 'send']);
    await chats.restart(chat);
    expect((await chats.read(chat)).setup.level).toBe(asks ? 'ask' : 'never');
  });
});
