import type { SharedState } from '@/backend/execution/flow/types';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import { runWithWorkspace, getCurrentWorkspace } from '@/utils/workspace';

const states = new Map<string, Map<string, SharedState>>();
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { get conversationStates() {
    const workspace = getCurrentWorkspace();
    if (!states.has(workspace)) states.set(workspace, new Map());
    return states.get(workspace)!;
  } },
}));
const tasks = new Map<string, SubflowTaskRecord>();
jest.mock('@/backend/services/subflowTasks', () => ({
  getTask: jest.fn(async (id: string) => tasks.get(`${getCurrentWorkspace()}:${id}`) ?? null),
  listTasks: jest.fn(async ({ conversationId }: { conversationId: string }) =>
    [...tasks.entries()].filter(([key, task]) => key.startsWith(`${getCurrentWorkspace()}:`) && task.originConversationId === conversationId).map(([, task]) => task)),
  patchTask: jest.fn(async (id: string, patch: Partial<SubflowTaskRecord> | ((current: SubflowTaskRecord) => Partial<SubflowTaskRecord>)) => {
    const key = `${getCurrentWorkspace()}:${id}`;
    const current = tasks.get(key);
    if (!current) return null;
    const next = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
    tasks.set(key, next);
    return next;
  }),
}));
const writeToAgent = jest.fn(async (..._letter: unknown[]) => undefined);
jest.mock('@/backend/execution/flow/chatMessages', () => ({ writeToAgent: (...letter: unknown[]) => writeToAgent(...letter) }));
jest.mock('@/backend/execution/flow/chatDelivery', () => ({ goesOnByItself: () => false }));
let saved: Partial<SharedState> | undefined;
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  ...jest.requireActual('@/backend/execution/flow/loadConversationState'), loadConversationStateReadOnly: async () => saved,
}));
import { promises as fs } from 'node:fs';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { readRunResource } from '@/backend/services/runResources';
import { executeSubflowCommunicationTool as execute, waitForActiveSubflows, publishSubflowCompletion, resumeSubflowOrchestrator } from '@/backend/execution/flow/subflowCommunication';
import { takeSteeringMessages, peekSteeringMessages, clearSteeringInbox, markSteeringDelivered } from '@/backend/execution/flow/steeringInbox';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { waitUntil } from '../helpers/waitFor';

function state(id: string, parent?: string): SharedState {
  const value = { conversationId: id, flowId: `flow-${id}`, logicalRunId: `run-${id}`, status: 'running', messages: [],
    ...(parent ? { parentRunId: parent, parentLogicalRunId: `run-${parent}` } : {}) } as unknown as SharedState;
  FlowExecutor.conversationStates.set(id, value);
  return value;
}
function task(status: SubflowTaskRecord['status'] = 'working'): SubflowTaskRecord {
  const value = { version: 1, taskId: 'task-child', uri: 'flujo://task/task-child', status, pollInterval: 1000, createdAt: 1, updatedAt: 1,
    originConversationId: 'parent', originLogicalRunId: 'run-parent', childConversationId: 'child', flowId: 'flow-child', input: { prompt: 'work' } } as SubflowTaskRecord;
  tasks.set(`${getCurrentWorkspace()}:${value.taskId}`, value);
  return value;
}
beforeEach(() => {
  states.clear(); tasks.clear();
  for (const workspace of ['default-workspace', 'other']) runWithWorkspace(workspace, () => {
    for (const id of ['parent', 'child', 'stranger', 'writer-a', 'writer-b']) clearSteeringInbox(id);
  });
});

it('delivers targeted parent instructions and child replies with stable IDs and provider-safe provenance', async () => {
  state('parent'); state('child', 'parent'); state('stranger');
  const args = { target: 'child', message: 'Use the revised plan' };
  const first = await execute('subflow_send_message', args, { conversationId: 'parent', toolCallId: 'call-1' });
  await execute('subflow_send_message', args, { conversationId: 'parent', toolCallId: 'call-1' });
  expect(first).toMatchObject({ success: true, data: { status: 'queued', recipientConversationId: 'child' } });
  expect(peekSteeringMessages('child')).toHaveLength(1);
  const message = takeSteeringMessages('child')[0];
  expect(message).toMatchObject({ injected: true, agentMessage: { senderConversationId: 'parent', recipientConversationId: 'child', kind: 'message' } });
  const wire = toApiMessages([message]);
  expect(wire[0]).not.toHaveProperty('agentMessage');
  expect(wire[0].content).toContain('Use the revised plan');
  expect(wire[0].content).toContain('parent');
  expect(await execute('subflow_send_message', { target: 'parent', message: 'I need a decision' }, { conversationId: 'child' })).toMatchObject({ success: true });
  expect(takeSteeringMessages('parent')[0].content).toContain('I need a decision');
  expect(peekSteeringMessages('stranger')).toEqual([]);
});

it('discovers exact background IDs and can steer before child initialization', async () => {
  state('parent'); task();
  expect(await execute('subflow_list', {}, { conversationId: 'parent' })).toMatchObject({ data: { agents: [{ conversationId: 'child', taskId: 'task-child' }] } });
  expect(await execute('subflow_send_message', { target: 'task-child', message: 'Correction' }, { conversationId: 'parent' })).toMatchObject({ success: true });
  expect(takeSteeringMessages('child')[0].content).toContain('Correction');
});

it('rejects unrelated and other-workspace recipients', async () => {
  state('parent'); state('stranger');
  runWithWorkspace('other', () => state('child', 'parent'));
  for (const target of ['stranger', 'child', 'parent']) {
    expect(await execute('subflow_send_message', { target, message: 'hello' }, { conversationId: 'parent' })).toMatchObject({ success: false });
  }
  expect(runWithWorkspace('other', () => peekSteeringMessages('child'))).toEqual([]);
});

it('does not send an old child reply into a new parent generation', async () => {
  state('parent').logicalRunId = 'replacement-run'; state('child', 'parent');
  expect(await execute('subflow_send_message', { target: 'parent', message: 'Late reply' }, { conversationId: 'child' })).toMatchObject({ success: false });
  expect(await execute('subflow_list', {}, { conversationId: 'parent' })).toMatchObject({ data: { agents: [] } });
});

it.each(['completed', 'error', 'capped'] as const)('lets a child that ended (%s) go on with a message', async status => {
  state('parent'); state('child', 'parent').status = status;
  writeToAgent.mockClear();
  expect(await execute('subflow_send_message', { target: 'child', message: 'hello' }, { conversationId: 'parent' }))
    .toMatchObject({ success: true, data: { delivery: 'starts_again' } });
  expect(writeToAgent).toHaveBeenCalledWith('child', expect.objectContaining({ content: expect.stringContaining('hello') }));
  expect(peekSteeringMessages('child')).toEqual([]);
});

it('starts neither a child that was stopped nor a parent that ended', async () => {
  state('parent').status = 'completed'; state('child', 'parent');
  writeToAgent.mockClear();
  expect(await execute('subflow_send_message', { target: 'parent', message: 'hello' }, { conversationId: 'child' })).toMatchObject({ success: false });
  state('parent'); state('child', 'parent').isCancelled = true;
  expect(await execute('subflow_send_message', { target: 'child', message: 'hello' }, { conversationId: 'parent' })).toMatchObject({ success: false });
  FlowExecutor.conversationStates.delete('child');
  task('completed');
  saved = { status: 'error', recovery: { classification: 'cancelled' } } as Partial<SharedState>;
  expect(await execute('subflow_send_message', { target: 'child', message: 'hello' }, { conversationId: 'parent' }))
    .toMatchObject({ success: false, error: expect.stringContaining('not running') });
  saved = undefined;
  expect(writeToAgent).not.toHaveBeenCalled();
});

it('preserves Persona fencing and does not swallow revoked authority', async () => {
  const parent = state('parent'); state('child', 'parent');
  parent.executionAuthority = { assertCurrent: async () => { throw new Error('revoked'); } } as unknown as SharedState['executionAuthority'];
  await expect(execute('subflow_send_message', { target: 'child', message: 'hello' }, { conversationId: 'parent' })).rejects.toMatchObject({ code: 'flow_execution_authority_lost' });
  expect(peekSteeringMessages('child')).toEqual([]);
});

it('wakes a waiting child for a parent reply without consuming it inside a tool exchange', async () => {
  state('parent'); state('child', 'parent'); task();
  const waiting = execute('subflow_wait', { target: 'parent', timeoutMs: 1000 }, { conversationId: 'child' });
  await execute('subflow_send_message', { target: 'child', message: 'Proceed' }, { conversationId: 'parent' });
  expect(await waiting).toMatchObject({ data: { reason: 'message' } });
  expect(peekSteeringMessages('child')).toHaveLength(1);
});

it('does not busy-loop on an already finished child while another is working', async () => {
  state('parent'); state('child', 'parent').status = 'completed'; state('other-child', 'parent');
  expect(await execute('subflow_wait', { timeoutMs: 0 }, { conversationId: 'parent' })).toMatchObject({ data: { reason: 'timeout', agents: [{ conversationId: 'other-child' }] } });
});

it('holds a finishing parent until a worker message arrives', async () => {
  const parent = state('parent'); parent.launchedTaskIds = ['task-child']; state('child', 'parent'); task();
  const waiting = waitForActiveSubflows(parent);
  await execute('subflow_send_message', { target: 'parent', message: 'Please clarify' }, { conversationId: 'child' });
  expect(await waiting).toBe(true);
  expect(peekSteeringMessages('parent')[0].content).toContain('Please clarify');
});

it('delivers completion once and lets the parent finish after it has seen the result', async () => {
  const parent = state('parent'); parent.launchedTaskIds = ['task-child']; state('child', 'parent');
  const completed = task('completed'); completed.outputText = 'Done';
  expect(await waitForActiveSubflows(parent)).toBe(true);
  parent.messages.push(...takeSteeringMessages('parent'));
  await publishSubflowCompletion(completed);
  expect(peekSteeringMessages('parent')).toEqual([]);
  expect(await waitForActiveSubflows(parent)).toBe(false);
});

it('gives the parent a part of a very long result with the address of the whole', async () => {
  state('parent'); state('child', 'parent');
  const long = `start ${'x'.repeat(2_000_000)} the last line`;
  await publishSubflowCompletion({ ...task('completed'), outputText: long });
  const content = String(takeSteeringMessages('parent')[0].content);
  expect(content.length).toBeLessThan(long.length);
  expect(content).toContain('the last line');
  const [address] = /flujo:\/\/run\/[\w/-]+/.exec(content)!;
  expect(JSON.stringify((await readRunResource(address))?.contents)).toContain(long);
});

it('keeps the whole result readable while the disk is too full to store it', async () => {
  state('parent'); state('child', 'parent');
  const long = `start ${'x'.repeat(2_000_000)} the last line`;
  const full = jest.spyOn(fs, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
  await publishSubflowCompletion({ ...task('completed'), outputText: long });
  full.mockRestore();
  const content = String(takeSteeringMessages('parent')[0].content);
  expect(content.length).toBeLessThan(long.length);
  const [address] = /flujo:\/\/run\/[\w/-]+/.exec(content)!;
  expect(JSON.stringify((await readRunResource(address))?.contents)).toContain(long);
});

it('cancellation stops an automatic parent wait', async () => {
  const parent = state('parent'); parent.launchedTaskIds = ['task-child']; task();
  const waiting = waitForActiveSubflows(parent); parent.isCancelled = true;
  expect(await waiting).toBe(false);
});


it('returns from Finish to the launching process so a worker question can be answered', async () => {
  const parent = state('parent');
  parent.currentNodeId = 'finish'; parent.subflowOrchestratorNodeId = 'orchestrator';
  parent.flowSnapshot = { id: 'flow', nodes: [{ id: 'finish', type: 'finish' }, { id: 'orchestrator', type: 'process' }] } as SharedState['flowSnapshot'];
  await resumeSubflowOrchestrator(parent);
  expect(parent.currentNodeId).toBe('orchestrator');
});


it('prevents a synchronous child from deadlocking on a parent that is waiting for its result', async () => {
  state('parent'); state('child', 'parent');
  expect(await execute('subflow_send_message', { target: 'parent', message: 'A progress update' }, { conversationId: 'child' }))
    .toMatchObject({ success: true, data: { replyAvailability: 'after_child_returns' } });
  expect(await execute('subflow_wait', { target: 'parent' }, { conversationId: 'child' }))
    .toMatchObject({ success: false, error: expect.stringContaining('synchronous subflow') });
});

describe('family messages (#1706 step 6)', () => {
  function sibling(id: string, title: string): SharedState {
    const value = state(id, 'parent');
    (value as { title?: string }).title = title;
    return value;
  }

  it('lets children of one parent message each other by name or id, and lists them as siblings', async () => {
    state('parent'); sibling('writer-a', 'researcher'); sibling('writer-b', 'editor');
    const listed = await execute('subflow_list', {}, { conversationId: 'writer-a' });
    expect(listed).toMatchObject({ success: true });
    const agents = (listed.data as { agents: Array<{ conversationId: string; relation: string; name?: string }> }).agents;
    expect(agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ conversationId: 'parent', relation: 'parent' }),
      expect.objectContaining({ conversationId: 'writer-b', relation: 'sibling', name: 'editor' }),
    ]));
    expect(await execute('subflow_send_message', { target: 'editor', message: 'Can you check my outline?' }, { conversationId: 'writer-a', toolCallId: 'call-a' })).toMatchObject({ success: true, data: { recipientConversationId: 'writer-b' } });
    expect(takeSteeringMessages('writer-b')[0].content).toMatch(/^\[Agent message from researcher \(writer-a\)\]\nCan you check my outline\?/);
    expect(await execute('subflow_send_message', { target: 'writer-a', message: 'Done.' }, { conversationId: 'writer-b' })).toMatchObject({ success: true });
    expect(takeSteeringMessages('writer-a')[0].content).toContain('Done.');
  });

  it('reaches every running family member with "family", shows @mentions, and says when each message arrived', async () => {
    state('parent'); sibling('writer-a', 'researcher'); sibling('writer-b', 'editor');
    const sent = await execute('subflow_send_message', { target: 'family', message: 'Draft is ready, @editor please look first.' }, { conversationId: 'writer-a', toolCallId: 'call-family' });
    expect(sent).toMatchObject({ success: true, data: { audience: 'family' } });
    const recipients = (sent.data as { recipients: Array<{ conversationId: string; messageId: string; mentioned: boolean }> }).recipients;
    expect(recipients.map((recipient) => [recipient.conversationId, recipient.mentioned]).sort()).toEqual([['parent', false], ['writer-b', true]]);
    const toEditor = takeSteeringMessages('writer-b')[0];
    expect(toEditor.content).toMatch(/to the family, mentioning you\]/);
    expect(takeSteeringMessages('parent')[0].content).toMatch(/to the family\]/);
    const before = await execute('subflow_list', {}, { conversationId: 'writer-a' });
    const editor = () => (before.data as { agents: Array<{ conversationId: string; lastMessage?: { status: string } }> }).agents.find((agent) => agent.conversationId === 'writer-b');
    expect(editor()?.lastMessage?.status).toBe('queued');
    markSteeringDelivered('writer-b', [toEditor.id!]);
    await new Promise((resolve) => setImmediate(resolve));
    const after = await execute('subflow_list', {}, { conversationId: 'writer-a' });
    expect((after.data as { agents: Array<{ conversationId: string; lastMessage?: { status: string; deliveredAt?: number } }> }).agents.find((agent) => agent.conversationId === 'writer-b')?.lastMessage).toMatchObject({ status: 'delivered', deliveredAt: expect.any(Number) });
  });

  it('marks a message to an agent that ended before reading it as not delivered, and keeps receipts on the child\'s task', async () => {
    state('parent'); task(); state('child', 'parent');
    const sent = await execute('subflow_send_message', { target: 'task-child', message: 'One more thing' }, { conversationId: 'parent', toolCallId: 'call-late' });
    expect(sent).toMatchObject({ success: true });
    await waitUntil(() => Boolean(tasks.get(`${getCurrentWorkspace()}:task-child`)?.messageReceipts));
    expect(tasks.get(`${getCurrentWorkspace()}:task-child`)?.messageReceipts?.[0]).toMatchObject({ from: 'parent', to: 'child', status: 'queued' });
    takeSteeringMessages('child');
    FlowExecutor.conversationStates.get('child')!.status = 'completed';
    const listed = await execute('subflow_list', {}, { conversationId: 'parent' });
    expect((listed.data as { agents: Array<{ conversationId: string; lastMessage?: { status: string } }> }).agents.find((agent) => agent.conversationId === 'child')?.lastMessage?.status).toBe('not_delivered');
  });

  it('brings a child\'s unfinished checklist items back with its result', async () => {
    state('parent'); const child = state('child', 'parent');
    child.todos = [
      { id: '1', content: 'Read the sources', status: 'done', createdAt: 1, updatedAt: 1 },
      { id: '2', content: 'Write the summary', status: 'in_progress', createdAt: 1, updatedAt: 1 },
    ];
    await publishSubflowCompletion({ ...task('completed'), outputText: 'Half done.' });
    expect(takeSteeringMessages('parent')[0].content).toMatch(/Half done\.\nUnfinished checklist items: Write the summary/);
  });

  it('lets a helper with no children of its own wait for its parent and siblings instead of returning at once', async () => {
    state('parent'); sibling('writer-a', 'researcher'); sibling('writer-b', 'editor');
    expect(await execute('subflow_wait', { timeoutMs: 0 }, { conversationId: 'writer-b' })).toMatchObject({ data: { reason: 'timeout' } });
    const waiting = execute('subflow_wait', { timeoutMs: 1000 }, { conversationId: 'writer-b' });
    await execute('subflow_send_message', { target: 'editor', message: 'Hi editor, the summary comes in a minute.' }, { conversationId: 'writer-a' });
    expect(await waiting).toMatchObject({ data: { reason: 'message' } });
  });

  it('answers at once when no one in the family is left to write', async () => {
    state('parent').status = 'completed'; sibling('writer-b', 'editor');
    expect(await execute('subflow_wait', { timeoutMs: 1000 }, { conversationId: 'writer-b' })).toMatchObject({ data: { reason: 'no_children' } });
  });
});
