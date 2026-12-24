import { createHash } from 'node:crypto';
const runMock = jest.fn(async (..._args: any[]): Promise<any> => undefined);
const persistMock = jest.fn(async (..._args: any[]): Promise<void> => undefined);
const readMock = jest.fn(async (..._args: any[]): Promise<any> => undefined);
const copyMock = jest.fn(async (..._args: any[]): Promise<any> => undefined);
const captureMock = jest.fn(async (..._args: any[]): Promise<any> => undefined);
const kvMock = jest.fn(async (..._args: any[]): Promise<any> => undefined);
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: any[]) => runMock(...args) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
// Live state is read through the dependency-free registry; share this suite's map.
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => jest.requireMock<{ FlowExecutor: { conversationStates: Map<string, unknown> } }>('@/backend/execution/flow/FlowExecutor').FlowExecutor.conversationStates,
}));
jest.mock('@/backend/execution/flow/subflowRecovery', () => ({
  persistSubflowParent: (...args: any[]) => persistMock(...args),
  readPersistedSubflowParent: (...args: any[]) => readMock(...args), syncLaneFromPersistedChild: jest.fn(async () => false),
}));
jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: jest.fn(async (id: string) => ({ id, name: id })) } }));
jest.mock('@/backend/services/runResources', () => ({
  copyRunResourceToConversation: (...args: any[]) => copyMock(...args),
  getRunResourceLocalPath: jest.fn(async (uri: string) => `/parent/${uri.split('/').at(-1)}.dat`),
  writeRunResource: (...args: any[]) => captureMock(...args),
}));
jest.mock('@/backend/execution/flow/resolveKvNodeRefs', () => ({
  resolveKvNodeRefs: jest.fn(async text => text), captureKvValue: (...args: any[]) => kvMock(...args),
}));
import { SubflowNode } from '@/backend/execution/flow/nodes/SubflowNode';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { reconcileSubflowFold } from '@/backend/execution/flow/subflowFoldFence';
import { FlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import type { SharedState, SubflowNodeParams } from '@/backend/execution/flow/types';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
function state(): SharedState {
  const shared = { conversationId: 'output-parent', logicalRunId: 'output-run', flowId: 'parent', status: 'running',
    title: 'Parent', createdAt: 1, updatedAt: 1, currentNodeId: 'sub',
    messages: [{ id: 'original', role: 'user', content: 'Original history', timestamp: 1 }],
    trackingInfo: { executionId: 'exec', startTime: 1, nodeExecutionTracker: [] },
  } as SharedState;
  FlowExecutor.conversationStates.set(shared.conversationId!, shared); return shared;
}
const params = (extra: Record<string, unknown> = {}): SubflowNodeParams => ({ id: 'sub', type: 'subflow', properties: {
  subflowId: 'child', inputMode: 'isolated', promptTemplate: 'work', spawnBriefs: ['first', 'second'], saveConversation: true,
  resultPresentation: 'separate', ...extra,
} } as SubflowNodeParams);
function node() { const instance = new SubflowNode(); instance.successors = new Map([['NEXT', {} as SubflowNode]]); return instance; }
let durable: SharedState | undefined;
/** FLUJO joins the saves of jobs that go on at the same time; a copy of all jobs for each of them would be the test's own work. */
const copyOnlyTheFold = async (shared: SharedState, options?: { publishLive?: boolean }) => {
  if (options?.publishLive === false) durable = structuredClone(shared);
};
beforeEach(() => {
  durable = undefined; FlowExecutor.conversationStates.clear();
  runMock.mockReset().mockImplementation(async ({ prompt, conversationId }) => ({ status: 'completed', outputText: `DONE:${prompt}`, conversationId, sharedState: {} }));
  persistMock.mockReset().mockImplementation(async shared => { durable = structuredClone(shared); });
  readMock.mockReset().mockImplementation(async () => durable && structuredClone(durable));
  copyMock.mockReset().mockImplementation(async ({ uri }) => ({ uri: `flujo://run/output-parent/${uri.split('/').at(-1)}`, id: uri.split('/').at(-1), conversationId: 'output-parent' }));
  captureMock.mockReset().mockResolvedValue({ skipped: 'disk-full' }); kvMock.mockReset().mockResolvedValue({});
});
afterEach(() => { jest.restoreAllMocks(); });

it('folds the answers of 5,000 jobs once, and a stale failure changes nothing', async () => {
  const jobs = 5_000;
  persistMock.mockImplementation(copyOnlyTheFold);
  const shared = state(), instance = node(), config = params({ spawnBriefs: Array.from({ length: jobs }, (_, i) => `job-${i}`) });
  const prep = await instance.prep(shared, config);
  const result = await instance.execCore(prep);
  await instance.post(prep, result, shared, config);
  expect(runMock).toHaveBeenCalledTimes(jobs);
  expect(shared.messages).toHaveLength(jobs + 1);
  expect(shared.messages.at(-1)!.content).toContain(`DONE:job-${jobs - 1}`);
  await instance.post(prep, { success: false, error: 'stale failure' }, shared, config);
  expect(shared.messages).toHaveLength(jobs + 1);
  expect(shared.subflowInvocations![prep.invocationId!].status).toBe('folded');
  expect(durable!.messages).toHaveLength(jobs + 1);
});

it('joins answers of 70 million characters with a separator of any length', async () => {
  const shared = state(), instance = node(), config = params({ joinSeparator: '-'.repeat(1_000_000), resultPresentation: 'joined' });
  runMock.mockImplementation(async ({ prompt }) => ({ status: 'completed', outputText: prompt[0].repeat(35_000_000), sharedState: {} }));
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  await instance.post(prep, result, shared, config);
  expect(shared.lastResponse).toHaveLength(71_000_000);
});

it('keeps, frames and captures an answer of 40 million characters', async () => {
  const shared = state(), instance = node(), config = params({ spawnBriefs: ['one'], captureVariable: 'out', captureResource: 'out' });
  const original = 'owned'.repeat(8_000_000);
  runMock.mockResolvedValue({ status: 'completed', outputText: original, sharedState: {} });
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  await instance.post(prep, result, shared, config);
  expect(shared.subflowInvocations![prep.invocationId!].lanes[0]).toMatchObject({ status: 'completed', attempt: 1 });
  expect(shared.variables!.out).toHaveLength(original.length);
  expect(String(shared.messages.at(-1)!.content).endsWith('ownedowned')).toBe(true);
  expect(captureMock).toHaveBeenCalledTimes(1); expect(runMock).toHaveBeenCalledTimes(1);
});

it('keeps an error text of any length', async () => {
  const shared = state(), instance = node(), config = params({ spawnBriefs: ['one'] });
  const error = '\u0000'.repeat(40_000_000);
  runMock.mockResolvedValue({ status: 'error', outputText: '', error: { message: error }, sharedState: {} });
  const prep = await instance.prep(shared, config);
  const result = await instance.execCore(prep);
  expect(result.success).toBe(false); expect(result.error).toHaveLength(error.length);
  expect(shared.subflowInvocations![prep.invocationId!].lanes[0].error).toHaveLength(error.length);
});

it.each(['before', 'after'] as const)('reconciles a %s-commit persistence failure without a duplicate fold', async phase => {
  const shared = state(), instance = node(), config = params({ captureVariable: 'out' });
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  const originalMessages = shared.messages;
  const failure = new Error(`${phase} snapshot failure`);
  persistMock.mockImplementationOnce(async staged => {
    expect(shared.messages).toBe(originalMessages); expect(shared.variables).toBeUndefined();
    if (phase === 'after') durable = structuredClone(staged);
    throw failure;
  });
  if (phase === 'before') {
    await expect(instance.post(prep, result, shared, config)).rejects.toBe(failure);
    expect(shared.messages).toBe(originalMessages); expect(shared.subflowInvocations![prep.invocationId!].foldedAt).toBeUndefined();
    const retry = await instance.prep(shared, config), again = await instance.execCore(retry);
    await instance.post(retry, again, shared, config);
  } else await expect(instance.post(prep, result, shared, config)).resolves.toBe('NEXT');
  expect(runMock).toHaveBeenCalledTimes(2); expect(shared.messages).toHaveLength(3);
  expect(shared.subflowInvocations![prep.invocationId!].foldReceipt?.messageIds).toEqual(shared.messages.slice(1).map(message => message.id));
  expect(shared.variables?.out).toContain('DONE:first');
  // Crash after fold, before graph transition. Restored presentation and visit
  // receipt must skip child dispatch and all parent-side effects.
  const restored = structuredClone(durable!);
  FlowExecutor.conversationStates.set(restored.conversationId!, restored);
  const restoredPrep = await instance.prep(restored, config);
  expect(restoredPrep.invocationId).toBe(prep.invocationId); expect(restoredPrep.resultPresentation).toBe('separate');
  const restoredResult = await instance.execCore(restoredPrep);
  await instance.post(restoredPrep, restoredResult, restored, config);
  expect(restored.messages).toHaveLength(3); expect(runMock).toHaveBeenCalledTimes(2);
});

it('promotes each source once across joined/separate aliases with ordered references, a few at once', async () => {
  const shared = state(), instance = node(), config = params({ captureVariable: 'out' });
  const refs = Array.from({ length: 7 }, (_, index) => ({ type: 'image' as const, resourceUri: `flujo://run/child/art-${index}` }));
  runMock.mockResolvedValue({ status: 'completed', outputText: '', outputMedia: refs, sharedState: {} });
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  let active = 0, peak = 0;
  copyMock.mockImplementation(async ({ uri }) => {
    active++; peak = Math.max(peak, active); await Promise.resolve(); active--;
    return { uri: uri.replace('/child/', '/output-parent/'), conversationId: 'output-parent', id: uri.split('/').at(-1) };
  });
  await instance.post(prep, result, shared, config);
  expect(copyMock).toHaveBeenCalledTimes(7); expect(peak).toBeGreaterThan(1);
  const uris = refs.map(part => part.resourceUri.replace('/child/', '/output-parent/'));
  expect(shared.messages[1].media?.map(part => part.resourceUri)).toEqual(uris);
  expect(shared.messages[2].media?.map(part => part.resourceUri)).toEqual(uris);
  expect(copyMock.mock.calls.every(([input]) => input.idempotencyKey.includes(prep.invocationId!))).toBe(true);
});

it('fences later checkpoint writes when a committed fold cannot yet be read back', async () => {
  const shared = state(), instance = node(), config = params();
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  persistMock.mockImplementationOnce(async staged => { durable = structuredClone(staged); throw new Error('ack failed'); });
  readMock.mockRejectedValueOnce(new Error('storage unavailable')).mockRejectedValueOnce(new Error('still unavailable'));
  await expect(instance.post(prep, result, shared, config)).rejects.toThrow('storage unavailable');
  expect(shared.messages).toHaveLength(1); expect(durable!.messages).toHaveLength(3);
  // persistConversationState calls this same fence before every write. Failed
  // readback remains fenced instead of overwriting a committed fold as error.
  await expect(reconcileSubflowFold(shared)).rejects.toThrow('still unavailable');
  await expect(reconcileSubflowFold(shared)).resolves.toBe(true);
  expect(shared.messages).toHaveLength(3); expect(shared.subflowInvocations![prep.invocationId!].status).toBe('folded');
  expect(runMock).toHaveBeenCalledTimes(2);
});

it('adds 5,000 files of one answer to the chat', async () => {
  const shared = state(), instance = node(), config = params({ spawnBriefs: ['one'] });
  const refs = Array.from({ length: 5_000 }, (_, index) => ({ type: 'file' as const, resourceUri: `flujo://run/child/f-${index}` }));
  runMock.mockResolvedValue({ status: 'completed', outputText: 'done', outputMedia: refs, sharedState: {} });
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  await instance.post(prep, result, shared, config);
  expect(shared.messages.at(-1)!.media).toHaveLength(5_000);
  expect(shared.messages.at(-1)!.media![4_999].resourceUri).toBe('flujo://run/output-parent/f-4999');
});

it('holds the private fold until every started promotion drains after authority loss', async () => {
  const shared = state(), instance = node(), config = params(), entered = deferred(), finish = deferred();
  const refs = Array.from({ length: 5 }, (_, index) => ({ type: 'file' as const, resourceUri: `flujo://run/child/f-${index}` }));
  runMock.mockResolvedValue({ status: 'completed', outputText: 'done', outputMedia: refs, sharedState: {} });
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  const failure = new FlowExecutionAuthorityError('replaced lease');
  copyMock.mockImplementation(async ({ uri }) => {
    if (uri.endsWith('f-0')) { await Promise.resolve(); entered.resolve(); throw failure; }
    await finish.promise; return { uri: uri.replace('/child/', '/output-parent/'), id: uri.split('/').at(-1), conversationId: 'output-parent' };
  });
  let settled = false;
  const folding = instance.post(prep, result, shared, config);
  void folding.then(() => { settled = true; }, () => { settled = true; });
  await entered.promise; await Promise.resolve();
  expect(settled).toBe(false);
  expect(shared.messages).toHaveLength(1); expect(shared.subflowInvocations![prep.invocationId!].foldedAt).toBeUndefined();
  finish.resolve(); await expect(folding).rejects.toBe(failure);
  expect(shared.messages).toHaveLength(1);
});

it('retains unresolved KV intent and refuses replay after an ambiguous effect outcome', async () => {
  const shared = state(), instance = node(), config = params({ captureKv: 'out' });
  const prep = await instance.prep(shared, config), result = await instance.execCore(prep);
  kvMock.mockRejectedValueOnce(new Error('KV committed but acknowledgement failed'));
  await expect(instance.post(prep, result, shared, config)).rejects.toThrow('acknowledgement failed');
  expect(shared.messages).toHaveLength(1); expect(shared.variables).toBeUndefined();
  expect(shared.subflowInvocations![prep.invocationId!].captureKvReceipt?.status).toBe('pending');
  const retry = await instance.prep(shared, config), again = await instance.execCore(retry);
  await expect(instance.post(retry, again, shared, config)).rejects.toThrow('unresolved durable receipt');
  expect(kvMock).toHaveBeenCalledTimes(1); expect(runMock).toHaveBeenCalledTimes(2);
});
