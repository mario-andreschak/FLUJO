/** A tool of FLUJO's own that a person allows runs at once and exactly once, whatever happened between the question and the yes. */
import { randomUUID } from 'node:crypto';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { heldForApproval } from '@/backend/execution/flow/runToolApproval';
import { registerToolSet } from '@/backend/execution/flow/toolSets';
import { flowService } from '@/backend/services/flow';
import { getSchedulerService } from '@/backend/services/scheduler';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/logger', () => ({ ...jest.requireActual('@/utils/logger'), createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(120_000);

let chats: ChatsWithAis;
let rings = 0;
const dropBell = registerToolSet('bell', {
  tools: () => [{ name: 'ring_bell', description: 'Rings.', inputSchema: { type: 'object', properties: {} } }],
  execute: async () => ({ success: true, data: `Rang ${rings += 1} times` }),
});
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.connectAi('helper');
  await chats.saveAgent('helper', 'helper', 'Say one word.');
  const closing = await chats.saveAgent('closing', 'one', 'You close the shop.');
  const step = closing.nodes.find(({ type }) => type === 'process')!;
  Object.assign(step.data.properties!, { enableTodoTool: true, toolSets: ['bell'] });
  closing.nodes.push({ id: 'ask', type: 'subflow', position: { x: 0, y: 0 }, data: { type: 'subflow', label: 'Helper', properties: { subflowId: 'helper', inputMode: 'isolated' } } } as never);
  closing.edges.push(
    { id: 'to-helper', source: step.id, target: 'ask', type: 'custom', data: { edgeType: 'standard' } } as never,
    { id: 'from-helper', source: 'ask', target: 'closing-finish', type: 'custom', data: { edgeType: 'standard' } } as never);
  expect(await flowService.saveFlow(closing)).toMatchObject({ success: true });
});
beforeEach(() => {
  rings = 0;
  chats.asked.length = 0;
});
afterAll(async () => {
  dropBell();
  await chats.stop();
});

const stateOf = async (chat: string) => (await loadConversationState(chat))!;
const helped = () => chats.asked.filter(({ model }) => model === 'helper').length;

async function respond(chat: string, action: 'approve' | 'reject'): Promise<string | undefined> {
  const { POST } = await import('@/app/api/needs-you/[id]/route');
  const { id } = (await stateOf(chat)).pendingToolCalls![0];
  const response = await POST(makeLocalRequest({ body: { action } }), { params: Promise.resolve({ id: `${chat}~${id}` }) });
  expect(response.status).toBe(200);
  return goesOn(chat, id);
}
/** The chat is done, or asks about another call than the one that was answered. */
const goesOn = async (chat: string, answered: string) => {
  await waitUntil(async () => {
    const { status, pendingToolCalls } = await stateOf(chat);
    return status === 'completed' || (status === 'awaiting_tool_approval' && Boolean(pendingToolCalls?.length) && pendingToolCalls!.every(({ id }) => id !== answered));
  }, { timeoutMs: 30_000, waitingFor: 'the chat to go on' });
  await chats.settle();
  return (await stateOf(chat)).status;
};

async function asksFor(...tools: typeof chats.toolsToUse): Promise<string> {
  const chat = randomUUID();
  await chats.newChat(chat, { flowId: 'closing' });
  await chats.setup(chat, { level: 'ask' });
  chats.toolsToUse = tools;
  await chats.ask(chat, 'Close the shop');
  expect((await stateOf(chat)).status).toBe('awaiting_tool_approval');
  return chat;
}
const resultsOf = async (chat: string) => (await chats.read(chat)).messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));


const OWN = [
  { name: 'call_subflow_helper', args: { task: 'Say one word.' } },
  { name: 'start_subflow_helper', args: { task: 'Say one word.' } },
  { name: 'subflow_send_message', args: { taskId: 'nobody', message: 'Hello' } },
  { name: 'subflow_task_cancel', args: { taskId: 'nobody' } },
  { name: 'list_mcp_resources', args: {} },
  { name: 'ring_bell', args: {} },
];

describe.each([['at once', false], ['after FLUJO was restarted', true]])('answered %s', (_when, restarts) => {
  it.each(OWN)('$name is asked about once and runs once', async (tool) => {
    const chat = await asksFor(tool);
    expect((await stateOf(chat)).pendingToolCalls![0].asks?.helper).toBe(tool.name.endsWith('_helper') ? 'Helper' : undefined);
    if (restarts) await chats.restart(chat);
    expect(await respond(chat, 'approve')).toBe('completed');
    const results = await resultsOf(chat);
    expect(results).toHaveLength(1);
    if (tool.name.endsWith('_helper')) await waitUntil(() => helped() > 0, { timeoutMs: 30_000, waitingFor: 'the helper' });
    expect([helped(), rings]).toEqual([tool.name.endsWith('_helper') ? 1 : 0, tool.name === 'ring_bell' ? 1 : 0]);
  });

  it('nothing runs with a no', async () => {
    const chat = await asksFor(OWN[0]);
    if (restarts) await chats.restart(chat);
    expect(await respond(chat, 'reject')).toBe('completed');
    expect(helped()).toBe(0);
  });

  it('two in one answer each get their own yes', async () => {
    const chat = await asksFor([OWN[0], OWN[5]]);
    if (restarts) await chats.restart(chat);
    expect(await respond(chat, 'approve')).toBe('awaiting_tool_approval');
    expect(await respond(chat, 'approve')).toBe('completed');
    expect([helped(), rings]).toEqual([1, 1]);
  });
});

it('a yes that waits for the call to be made again counts once, for exactly this call', async () => {
  const state = await stateOf(await asksFor({ name: 'subflow_task_cancel', args: { taskId: 'a', why: 'b' } }));
  const [asked] = state.pendingToolCalls!;
  const again = (id: string, args: object) => ({ ...asked, id, function: { ...asked.function, arguments: JSON.stringify(args) } });
  state.allowedCalls = [asked.function];
  expect(await heldForApproval(state, [again('other', { taskId: 'c' })])).toHaveLength(1);
  expect(await heldForApproval(state, [again('same', { why: 'b', taskId: 'a' }), again('twice', { taskId: 'a', why: 'b' })])).toMatchObject([{ id: 'twice' }]);
});

it('an automation that asks before everything and holds all other work back goes on after the yes', async () => {
  const scheduler = getSchedulerService();
  const { execution } = await scheduler.create({
    name: 'Closing', enabled: false, flowId: 'closing', prompt: 'Close the shop', trigger: { type: 'schedule', cron: '0 8 * * *' },
    saveConversations: true, approvalPolicy: 'pause', superExclusive: true, startRestriction: 'exclusive',
  } as never);
  chats.toolsToUse = [OWN[0]];
  const { record } = await scheduler.runNow(execution!.id);
  expect(record).toMatchObject({ status: 'needs_approval' });
  expect(await respond(record!.conversationId!, 'approve')).toBe('completed');
  expect(helped()).toBe(1);
});
