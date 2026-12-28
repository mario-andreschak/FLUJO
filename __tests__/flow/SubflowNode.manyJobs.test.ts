const persistMock = jest.fn(async (..._args: unknown[]) => undefined);
const resourceMock = jest.fn(async (text: string, ..._args: unknown[]) => text);
jest.mock('@/backend/execution/flow/subflowRecovery', () => ({
  persistSubflowParent: (...args: unknown[]) => persistMock(...args), syncLaneFromPersistedChild: jest.fn(async () => false),
}));
jest.mock('@/backend/execution/flow/resolveRunResourceRefs', () => ({
  resolveRunResourceRefs: (text: string, ...args: unknown[]) => resourceMock(text, ...args),
}));
jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: jest.fn(async (id: string) => ({ id, name: id })) } }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
// Live state is read through the dependency-free registry; share this suite's map.
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => jest.requireMock<{ FlowExecutor: { conversationStates: Map<string, unknown> } }>('@/backend/execution/flow/FlowExecutor').FlowExecutor.conversationStates,
}));
jest.mock('@/backend/execution/flow/sessionTranscriptPolicy', () => ({
  prepareResumedSessionTranscript: jest.fn(async () => ({ kind: 'valid', summarized: false, trimmedTurns: 0 })),
}));

import { SubflowNode, runSubflowLanes, buildSessionFollowupInput } from '@/backend/execution/flow/nodes/SubflowNode';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import type { SharedState, SubflowNodeParams, SubflowNodePrepResult, SubflowInvocation } from '@/backend/execution/flow/types';
import { resolveSessionIdentity } from '@/backend/execution/flow/sessionManagement';

const MiB = 1024 ** 2;
const params = (properties: Record<string, unknown> = {}): SubflowNodeParams => ({
  id: 'sub-node', type: 'subflow', properties: { subflowId: 'child', inputMode: 'isolated', promptTemplate: 'DEFAULT', ...properties },
} as SubflowNodeParams);
const state = (): SharedState => ({ conversationId: 'prep-parent', logicalRunId: 'prep-run', flowId: 'parent', status: 'running',
  title: 'Preparation parent', createdAt: 1, updatedAt: 1,
  messages: [{ id: 'user', role: 'user', content: 'History', timestamp: 1 }],
  trackingInfo: { executionId: 'prep-execution', startTime: 1, nodeExecutionTracker: [] },
} as SharedState);
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { persistMock.mockClear(); resourceMock.mockReset().mockImplementation(async text => text); FlowExecutor.conversationStates.clear(); });
afterEach(() => { jest.restoreAllMocks(); });

it.each(['lines', 'json-array'] as const)('makes a job of each of 5,000 %s items, 11 MB in all', async itemSplit => {
  const jobs = 5_000, item = 'x'.repeat(2_300);
  const shared = state();
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: itemSplit === 'lines'
    ? `${item}\n`.repeat(jobs) : JSON.stringify(Array.from({ length: jobs }, () => item)) };
  const plan = await new SubflowNode().prep(shared, params({ mapOverList: true, itemSplit }));
  expect(plan.lanes).toHaveLength(jobs);
  expect(plan.lanes!.at(-1)!.input).toEqual({ prompt: item });
  expect(shared.handoffInput).toBeUndefined();
});

it('gives 1,000 jobs a history of a million characters and keeps that history once', async () => {
  const shared = state();
  shared.messages[0] = { ...shared.messages[0], content: 'H'.repeat(MiB) };
  const tasks = Array.from({ length: 1000 }, (_, index) => `task-${index}`);
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: '', tasks };
  FlowExecutor.conversationStates.set(shared.conversationId!, shared);
  const plan = await new SubflowNode().prep(shared, params({ inputMode: 'full-history' }));
  expect(JSON.stringify(shared.subflowInvocations).length).toBeLessThan(3 * MiB);
  const heard: string[] = [];
  const child = jest.fn(async ({ messages, conversationId }: any) => {
    expect(messages[0].content).toHaveLength(MiB);
    heard.push(messages.at(-1).content);
    return { status: 'completed', conversationId, outputText: 'done', sharedState: {} };
  });
  const result = await runSubflowLanes(plan, child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { messages: plan.messages! });
  expect(result.success).toBe(true);
  expect(heard.sort()).toEqual([...tasks].sort());
});

it('accepts and durably publishes all forty tasks without the legacy selector cap', async () => {
  const shared = state();
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: '', tasks: Array.from({ length: 40 }, (_, index) => `job-${index}`) };
  const result = await new SubflowNode().prep(shared, params());
  expect(result.lanes).toHaveLength(40);
  expect(shared.subflowInvocations?.[result.invocationId!].lanes).toHaveLength(40);
  expect(shared.handoffInput).toBeUndefined();
  expect(persistMock).toHaveBeenCalledTimes(1);
});

it('admits the original520 two-million-character parent with eight full-history tasks', async () => {
  const shared = state();
  shared.messages[0] = { ...shared.messages[0], content: 'H'.repeat(2_000_000) };
  const tasks = Array.from({ length: 8 }, (_, index) => `task-${index}`);
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: '', tasks };
  const plan = await new SubflowNode().prep(shared, params({ inputMode: 'full-history' }));
  expect(plan.lanes).toHaveLength(8);
  const invocation = shared.subflowInvocations![plan.invocationId!];
  expect(invocation.lanes.map(lane => lane.task?.content)).toEqual(tasks);
  expect(invocation.sharedInput && 'messages' in invocation.sharedInput ? invocation.sharedInput.messages[0].content : undefined).toHaveLength(2_000_000);
  expect(persistMock).toHaveBeenCalledTimes(1);
});

it('retries a rejected durable publication using the original invocation and lane identities', async () => {
  const shared = state();
  const tasks = ['original first', 'original second'];
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: '', tasks };
  const failure = new Error('snapshot save failed');
  persistMock.mockRejectedValueOnce(failure);
  await expect(new SubflowNode().prep(shared, params())).rejects.toBe(failure);
  const invocationId = shared.activeSubflowInvocationByNode!['sub-node'];
  const invocation = shared.subflowInvocations![invocationId];
  const identities = invocation.lanes.map(lane => ({ id: lane.id, conversationId: lane.conversationId }));
  expect(invocation.lanes.map(lane => lane.input && 'prompt' in lane.input ? lane.input.prompt : undefined)).toEqual(tasks);
  const retry = await new SubflowNode().prep(shared, params({ spawnBriefs: ['replacement must not win'] }));
  expect(retry.invocationId).toBe(invocationId);
  expect(retry.lanes!.map(lane => ({ id: lane.laneId, conversationId: lane.conversationId }))).toEqual(identities);
  expect(shared.subflowInvocations![invocationId]).toBe(invocation);
  expect(Object.keys(shared.subflowInvocations!)).toEqual([invocationId]);
  expect(persistMock).toHaveBeenCalledTimes(1);
});

it('goes on with a saved plan of 5,000 jobs', async () => {
  const shared = state();
  const invocation = { id: 'existing-invocation', status: 'running', parentNodeId: 'sub-node', concurrencyLimit: 4,
    sharedInput: { prompt: 'original' }, lanes: Array.from({ length: 5_000 }, (_, index) => ({
      id: `lane-${index}`, conversationId: `child-${index}`, subflowId: 'child', status: 'pending',
    })) } as SubflowInvocation;
  shared.subflowInvocations = { [invocation.id]: invocation };
  shared.activeSubflowInvocationByNode = { 'sub-node': invocation.id };
  const plan = await new SubflowNode().prep(shared, params());
  expect(plan.invocationId).toBe(invocation.id);
  expect(plan.lanes!.at(-1)!.laneId).toBe('lane-4999');
});

it('restores and schedules the exact original520 retained-history envelope without cloning lane inputs', async () => {
  const sizes = [3_600_000, 4_000_000, 4_400_000, 4_800_000, 5_200_000, 5_600_000, 3_800_000, 4_200_000];
  const shared = state();
  shared.messages[0] = { ...shared.messages[0], content: 'P'.repeat(2_000_000) };
  const invocation = { version: 1, id: 'original520', status: 'running', parentConversationId: shared.conversationId,
    parentRunId: shared.conversationId, parentNodeId: 'sub-node', concurrencyLimit: 4, depth: 1,
    sharedInput: { messages: shared.messages },
    lanes: sizes.map((size, index) => ({ id: `original-lane-${index}`, conversationId: `original-child-${index}`,
      subflowId: `flow-${index}`, status: index < 3 ? 'completed' : index === 3 ? 'error' : 'pending', attempt: index < 4 ? 1 : 0,
      ...(index < 3 ? { outputText: `old-result-${index}` } : {}),
      input: { messages: [{ id: `history-${index}`, role: 'user', content: 'H'.repeat(size), timestamp: 1 }] },
    })),
  } as SubflowInvocation;
  shared.subflowInvocations = { [invocation.id]: invocation };
  shared.activeSubflowInvocationByNode = { 'sub-node': invocation.id };
  FlowExecutor.conversationStates.set(shared.conversationId!, shared);
  const clone = jest.spyOn(global, 'structuredClone');
  const restored = await new SubflowNode().prep(shared, params());
  expect(clone).toHaveBeenCalledTimes(1);
  expect(clone).toHaveBeenCalledWith(shared.messages);
  expect(restored.messages![0].content).toHaveLength(2_000_000);
  restored.lanes!.forEach((lane, index) => expect(lane.input).toBe(invocation.lanes[index].input));
  const child = jest.fn(async ({ flowId, messages, conversationId }: any) => {
    const index = Number(flowId.split('-')[1]);
    expect(messages).toBe((invocation.lanes[index].input as { messages: unknown[] }).messages);
    return { status: 'completed', conversationId, outputText: `result-${index}`, sharedState: {} };
  });
  const result = await runSubflowLanes(restored, child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { messages: shared.messages });
  expect(result.success).toBe(true);
  expect(result.lanes).toHaveLength(8);
  expect(child.mock.calls.map(([input]) => input.flowId).sort()).toEqual(['flow-3', 'flow-4', 'flow-5', 'flow-6', 'flow-7']);
  expect(invocation.lanes.map(lane => lane.conversationId)).toEqual(sizes.map((_, index) => `original-child-${index}`));
  expect(clone).toHaveBeenCalledTimes(1);
});

it('carries the public request ceiling through every lane and reports a capped child', async () => {
  const requestModelOverrides = { maxTokens: 50 };
  const child = jest.fn(async (input: any) => {
    expect(input.requestModelOverrides).toEqual(requestModelOverrides);
    return { status: 'completed', outputText: 'partial', outputLimitReached: true, sharedState: {},
      messages: [{ id: 'partial', role: 'assistant', content: 'partial', cutOff: 'length' }] };
  });
  const result = await runSubflowLanes({
    nodeId: 'sub-node', depth: 1, showSteps: false, requestModelOverrides,
    lanes: [{ subflowId: 'child-a' }, { subflowId: 'child-b' }],
  } as SubflowNodePrepResult, child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { prompt: 'work' });

  expect(child).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ outputLimitReached: true, lanes: [
    { outputLimitReached: true }, { outputLimitReached: true },
  ] });
});

it('does not carry a persisted session visit\'s output limit into its next visit', async () => {
  const shared = state();
  const sessionKey = 'saved-session';
  const sessionIdentity = resolveSessionIdentity(shared.logicalRunId, 'sub-node', 'per-key', sessionKey)!;
  shared.subflowSessions = { [sessionIdentity]: {
    version: 1, conversationId: 'saved-child', nodeId: 'sub-node', sessionKey, visits: 1, lastUsedAt: 1, status: 'idle',
  } };
  FlowExecutor.conversationStates.set(shared.conversationId!, shared);
  const messages = [
    { id: 'old', role: 'assistant', content: 'partial', cutOff: 'length' },
    { id: 'new-user', role: 'user', content: 'try again' },
    { id: 'complete', role: 'assistant', content: 'complete' },
  ];
  const child = jest.fn(async () => ({
    status: 'completed', conversationId: 'saved-child', outputText: 'complete', outputLimitReached: false, messages,
    sharedState: { conversationId: 'saved-child', status: 'completed', messages },
  }));

  const result = await runSubflowLanes({
    nodeId: 'sub-node', nodeType: 'subflow', parentRunId: shared.conversationId, depth: 1, showSteps: false,
    persistConversation: true, sessionScope: 'per-key', sessionInputMode: 'resume',
    lanes: [{ subflowId: 'child', sessionKey }],
  } as SubflowNodePrepResult, child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { prompt: 'try again' });

  expect(child).toHaveBeenCalledWith(expect.objectContaining({
    conversationId: 'saved-child', resumeAsNewTurn: true,
    lane: expect.objectContaining({ sessionVisit: 2 }),
  }));
  expect(result).toMatchObject({ outputLimitReached: false, lanes: [{ outputLimitReached: false }] });
});

it('does not impose preparation source limits on existing child output fallback', async () => {
  const output = 'O'.repeat(4_500_000);
  const child = jest.fn(async () => ({ status: 'completed', outputText: '', sharedState: {},
    messages: [{ role: 'assistant', content: output }] }));
  const result = await runSubflowLanes({ nodeId: 'sub-node', lanes: [{ subflowId: 'child' }] } as SubflowNodePrepResult,
    child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { prompt: 'small input' });
  expect(result.success).toBe(true);
  expect(result.outputText).toBe(output);
});

it('gives a follow-up its text and files whole, however large they are', () => {
  const text = 'T'.repeat(9_000_000);
  const result = buildSessionFollowupInput({ messages: [{ id: 'media', timestamp: 1, role: 'user', content: [{ type: 'text', text }],
    media: [{ type: 'image', data: 'M'.repeat(35_000_000) }] }] });
  const message = 'messages' in result ? result.messages[0] : undefined;
  expect(message!.content).toHaveLength(text.length);
  expect(message!.media![0].data).toHaveLength(35_000_000);
});

it('gives the next helper the answers of all jobs of the step before, also when it goes on in its own chat', async () => {
  const job = (laneIndex: number) => ({ id: `job-${laneIndex}`, role: 'assistant', content: `answer ${laneIndex}`, timestamp: 2,
    subflowResult: { subflowId: 'child', laneIndex, laneCount: 3, status: 'completed' } }) as const;
  const messages = [...state().messages, { id: 'plan', role: 'assistant' as const, content: 'the plan', timestamp: 2 }, job(0), job(1), job(2)];

  const plan = await new SubflowNode().prep({ ...state(), messages }, params({ inputMode: 'latest-message' }));
  expect(plan.messages!.map(({ content }) => content)).toEqual(['History', 'answer 0', 'answer 1', 'answer 2']);

  expect(buildSessionFollowupInput({ messages })).toEqual({
    messages: [expect.objectContaining({ role: 'user', content: 'answer 0\n\nanswer 1\n\nanswer 2' })],
  });
});

it('lets as many jobs work at once as the author chose', async () => {
  const shared = state();
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: '', tasks: Array.from({ length: 40 }, (_, index) => `job-${index}`) };
  FlowExecutor.conversationStates.set(shared.conversationId!, shared);
  const plan = await new SubflowNode().prep(shared, params({ concurrencyLimit: 30 }));
  let active = 0, peak = 0;
  const child = jest.fn(async ({ conversationId }: any) => {
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => setImmediate(resolve));
    active--;
    return { status: 'completed', conversationId, outputText: 'done', sharedState: {} };
  });
  await runSubflowLanes(plan, child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { prompt: '' });
  expect(child).toHaveBeenCalledTimes(40);
  expect(peak).toBe(30);
});

it('fills a variable of any size into a task, as often as the task names it', async () => {
  const shared = state();
  shared.variables = { large: 'X'.repeat(MiB) };
  shared.handoffInput = { targetNodeId: 'sub-node', prompt: '', tasks: ['${var:large}'.repeat(20)] };
  const plan = await new SubflowNode().prep(shared, params());
  expect(plan.lanes![0].input && 'prompt' in plan.lanes![0].input ? plan.lanes![0].input.prompt : '').toHaveLength(20 * MiB);
});

it('resolves a few tasks at once and ends a failed preparation only when every read has ended', async () => {
  const shared = state();
  const handoff = { targetNodeId: 'sub-node', prompt: '', tasks: Array.from({ length: 40 }, (_, index) => '${res:item-' + index + '}') };
  shared.handoffInput = handoff;
  const entered = deferred(), finish = deferred();
  let active = 0, started = 0, settled = false;
  const failure = new Error('resource read failed');
  resourceMock.mockImplementation(async text => {
    if (!text.includes('${res:')) return text;
    active++; started++;
    if (started === 2) entered.resolve();
    try {
      if (text === '${res:item-0}') { await entered.promise; throw failure; }
      await finish.promise;
      return text;
    } finally { active--; }
  });
  const preparation = new SubflowNode().prep(shared, params());
  void preparation.then(() => { settled = true; }, () => { settled = true; });
  const refused = expect(preparation).rejects.toBe(failure);
  try {
    await entered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(started).toBeLessThan(40);
    expect(active).toBeGreaterThan(0);
    expect(settled).toBe(false);
    expect(shared.handoffInput).toBe(handoff);
    expect(shared.subflowInvocations).toBeUndefined();
  } finally { finish.resolve(); await refused; }
});

it('waits for the siblings of a lane execution after a durable publication failure', async () => {
  const shared = state();
  FlowExecutor.conversationStates.set(shared.conversationId!, shared);
  const plan = await new SubflowNode().prep(shared, params({ spawnBriefs: ['first', 'second'], concurrencyLimit: 2 }));
  const entered = deferred(), finish = deferred();
  const failure = new Error('durable lane save failed');
  let calls = 0, settled = false;
  const child = jest.fn(async ({ prompt, conversationId }: { prompt?: string; conversationId?: string }) => {
    if (++calls === 2) entered.resolve();
    await entered.promise;
    if (prompt === 'second') await finish.promise;
    return { status: 'completed', conversationId, outputText: `result:${prompt}`, sharedState: {} };
  });
  persistMock.mockImplementation(async () => {
    const first = shared.subflowInvocations![plan.invocationId!].lanes[0];
    if (first.status === 'completed' || first.status === 'error') throw failure;
  });
  const execution = runSubflowLanes(plan, child as any, { nodeId: 'sub-node', nodeType: 'subflow' }, { prompt: 'shared' });
  void execution.then(() => { settled = true; }, () => { settled = true; });
  const rejected = expect(execution).rejects.toBe(failure);
  try {
    await entered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(child).toHaveBeenCalledTimes(2);
  } finally { finish.resolve(); await rejected; persistMock.mockImplementation(async () => undefined); }
});
