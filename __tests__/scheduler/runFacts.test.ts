import { nextTurn, waitForCalls, waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
import { changesOf, draftOf } from '@/frontend/components/automations/form/automationDraft';
import { SchedulerService } from '@/backend/services/scheduler';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { automationAiGate, type PlannedExecution, type RunRecord, type TriggerFirePayload } from '@/shared/types/plannedExecution';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: jest.fn(async (key: string, fallback: unknown) =>
    store.has(key) ? structuredClone(store.get(key)) : fallback),
  saveItem: jest.fn(async (key: string, value: unknown) => { store.set(key, structuredClone(value)); }),
  clearItem: jest.fn(async (key: string) => { store.delete(key); }),
}));

const runFlow = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlow(...args) }));

const callTool = jest.fn();
const isServerDisabled = jest.fn();
const getServerStatus = jest.fn();
jest.mock('@/backend/services/mcp', () => ({ mcpService: {
  callTool: (...args: unknown[]) => callTool(...args),
  isServerDisabled: (...args: unknown[]) => isServerDisabled(...args),
  getServerStatus: (...args: unknown[]) => getServerStatus(...args),
} }));

const COMPLETED = { status: 'completed', outputText: 'done', messages: [], conversationId: 'x', sharedState: {} };
const INPUT = { name: 'Digest', enabled: true, flowId: 'flow-1', prompt: 'Go', trigger: { type: 'schedule' as const, cron: '0 9 * * *' } };

let profile: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let scheduler: SchedulerService;

beforeEach(async () => {
  store.clear();
  runFlow.mockReset().mockResolvedValue(COMPLETED);
  scheduler = new SchedulerService();
  profile = await installPrivateProfileFixture(metadata => { store.set('encryption_key', metadata); });
});
afterEach(async () => {
  for (const { id } of await scheduler.listConfigs()) await scheduler.delete(id);
  const { flushStatisticsEvents } = await import('@/backend/services/statistics');
  await flushStatisticsEvents();
  await profile.restore();
});

const create = async (extra: Record<string, unknown> = {}) => (await scheduler.create({ ...INPUT, ...extra })).execution!;
const saved = (id: string) => store.get(`planned-execution-runs/${id}`) as RunRecord[];

it.each<[TriggerFirePayload, RunRecord['cause']]>([
  [{ kind: 'schedule', summary: 'Schedule' }, { kind: 'schedule' }],
  [{ kind: 'webhook', summary: 'Webhook' }, { kind: 'webhook' }],
  [
    { kind: 'file', summary: '3 file changes', cause: { kind: 'file', count: 3 } },
    { kind: 'file', count: 3 },
  ],
])('saves what started a run beside the English text: %j', async (payload, cause) => {
  const { id } = await create();
  await scheduler.fire((await scheduler.get(id))!, payload);
  expect(saved(id)).toMatchObject([{ triggerSummary: payload.summary, cause }]);
});

it('saves why a start was skipped while a run was going', async () => {
  const execution = await create({ overlapStrategy: 'skip' });
  let finish = (_result: typeof COMPLETED) => {};
  runFlow.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const first = scheduler.fire(execution, { kind: 'schedule', summary: 'Schedule' });
  while (!runFlow.mock.calls.length) await new Promise(resolve => setImmediate(resolve));
  await scheduler.fire(execution, { kind: 'schedule', summary: 'Schedule' });
  finish(COMPLETED);
  await first;
  expect(saved(execution.id).find(({ status }) => status === 'skipped'))
    .toMatchObject({ error: 'Previous run still in progress', reason: { kind: 'still-running' } });
});

it.each([
  ['authentication_error', { kind: 'ended', modelId: 'model-b', error: expect.objectContaining({ errorClass: 'authentication' }) }],
  ['insufficient_quota', { kind: 'ended', modelId: 'model-b', error: expect.objectContaining({ code: 'insufficient_quota' }) }],
  ['HOST_ACCESS_REQUIRED', { kind: 'host-only' }],
  ['api_error', { kind: 'ended', modelId: 'model-b', error: expect.objectContaining({ message: 'Model execution failed' }) }],
])('saves what has to be done when a run fails with %s', async (code, reason) => {
  runFlow.mockResolvedValue({
    ...COMPLETED, status: 'error', modelsUsed: ['model-a', 'model-b'],
    error: { message: 'Model execution failed', statusCode: 500, details: { message: 'no', code } },
  });
  const { id } = await create();
  const { record } = await scheduler.runNow(id);
  expect(record).toMatchObject({ status: 'error', cause: { kind: 'manual' }, error: 'Model execution failed' });
  expect(record?.reason).toEqual(reason);
});

it('tells the page why an automation cannot start', async () => {
  const execution = await create();
  scheduler.reportTriggerNotice(execution.id, 'The server skipped some events.', { kind: 'events-lost' });
  expect(scheduler.getStatus(execution)).toMatchObject({
    lastTriggerError: 'The server skipped some events.', startProblem: { kind: 'events-lost' },
  });
});

it.each([
  ['requires_authentication', false, { kind: 'app-signed-out', app: 'gmail' }],
  ['connected', true, { kind: 'app-off', app: 'gmail' }],
  ['connected', false, { kind: 'app-refused', app: 'gmail' }],
  ['disconnected', false, undefined],
])('says which app is in the way when it is %s and switched off is %s', async (status, isOff, startProblem) => {
  callTool.mockResolvedValue({ success: false, error: 'no answer' });
  isServerDisabled.mockResolvedValue(isOff);
  getServerStatus.mockResolvedValue({ status });
  await scheduler.start();
  const execution = await create({ trigger: { type: 'mcp-poll', serverName: 'gmail', toolName: 'list', args: {}, cron: '* * * * * *', evaluate: { mode: 'on-change' } } });
  await (startProblem ? waitUntil(() => scheduler.getStatus(execution).startProblem !== undefined) : waitForCalls(getServerStatus));
  expect(scheduler.getStatus(execution)).toMatchObject({ lastTriggerError: expect.any(String), ...(startProblem && { startProblem }) });
  await nextTurn();
  expect(scheduler.getStatus(execution).startProblem).toEqual(startProblem);
  await scheduler.delete(execution.id);
});

it('keeps the known reason while it looks again why an app does not answer', async () => {
  callTool.mockResolvedValueOnce({ success: false, error: 'no answer' }).mockResolvedValue({ success: false, error: 'gone again' });
  isServerDisabled.mockResolvedValue(false);
  getServerStatus.mockResolvedValue({ status: 'requires_authentication' });
  await scheduler.start();
  const execution = await create({ trigger: { type: 'mcp-poll', serverName: 'gmail', toolName: 'list', args: {}, cron: '* * * * * *', evaluate: { mode: 'on-change' } } });
  await waitUntil(() => scheduler.getStatus(execution).startProblem !== undefined);
  isServerDisabled.mockReturnValue(new Promise(() => undefined));
  await waitUntil(() => scheduler.getStatus(execution).lastTriggerError!.includes('gone again'));
  expect(scheduler.getStatus(execution).startProblem).toEqual({ kind: 'app-signed-out', app: 'gmail' });
  await scheduler.delete(execution.id);
});

it('says that a start is tried again when it could not begin, and not that something is wrong with its time', async () => {
  const execution = await create();
  jest.mocked(loadItem).mockRejectedValueOnce(new Error('disk busy'));
  const run = scheduler.fire(execution, { kind: 'schedule', summary: 'Schedule' });
  await waitUntil(() => scheduler.getStatus(execution).lastTriggerError === 'disk busy');
  expect(scheduler.getStatus(execution).startProblem).toEqual({ kind: 'tries-again' });
  await expect(run).resolves.toMatchObject({ status: 'completed' });
  expect(scheduler.getStatus(execution).lastTriggerError).toBeUndefined();
});

it('keeps a schedule going whose place could not be saved when it was set up', async () => {
  await scheduler.start();
  const execution = await create({ enabled: false, trigger: { type: 'schedule', cron: '* * * * * *' } });
  const save = jest.mocked(saveItem).getMockImplementation()!;
  jest.mocked(saveItem).mockImplementation(async (key, value) => {
    if (!String(key).startsWith('planned-execution-state/')) return save(key, value);
    jest.mocked(saveItem).mockImplementation(save);
    throw new Error('disk full');
  });
  await scheduler.update(execution.id, { enabled: true });
  expect(scheduler.getStatus(execution)).toMatchObject({ armed: true, startProblem: { kind: 'goes-on' } });
  await waitForCalls(runFlow);
  await waitUntil(() => scheduler.getStatus(execution).lastTriggerError === undefined);
  await scheduler.delete(execution.id);
});

describe('a change to an automation with rules from before', () => {
  const change = async (saved: Record<string, unknown>, changes: Partial<ReturnType<typeof draftOf>>) => {
    const { id } = await create();
    const file = store.get('planned_executions') as { executions: PlannedExecution[] };
    store.set('planned_executions', { ...file, executions: [{ ...file.executions[0], ...saved }] });
    const before = (await scheduler.get(id))!;
    const { personaId: _personaId, behaviorSlotKey: _behaviorSlotKey, modelId: _modelId, given: _given, pausedUntil: _pausedUntil, ...patch } = changesOf({ ...draftOf(before), ...changes }, before.name, before);
    return scheduler.update(id, patch);
  };
  const poll = { type: 'mcp-poll' as const, serverName: 'gmail', toolName: 'list', args: {}, cron: '*/5 * * * *' };
  const condition = { mode: 'llm-gate' as const, condition: 'urgent', modelId: 'm' };

  it('keeps the condition that stood in its start', async () => {
    const { execution } = await change({ trigger: { ...poll, evaluate: condition } }, { trigger: { ...poll, cron: '*/10 * * * *', evaluate: { mode: 'on-change' } } });
    expect(execution?.trigger).toMatchObject({ cron: '*/10 * * * *' });
    expect(automationAiGate(execution!)).toEqual(condition);
  });

  it('lets one that ran only one at a time run side by side', async () => {
    const { execution, error } = await change({ startRestriction: 'singleton' }, { overlapStrategy: 'parallel' });
    expect(error).toBeUndefined();
    expect(execution).toMatchObject({ overlapStrategy: 'parallel', startRestriction: 'unrestricted' });
  });
});

it('says nothing new while an app keeps failing for the same reason', async () => {
  callTool.mockResolvedValue({ success: false, error: 'no answer' });
  isServerDisabled.mockResolvedValue(false);
  getServerStatus.mockResolvedValue({ status: 'requires_authentication' });
  await scheduler.start();
  const execution = await create({ trigger: { type: 'mcp-poll', serverName: 'gmail', toolName: 'list', args: {}, cron: '* * * * * *', evaluate: { mode: 'on-change' } } });
  await waitUntil(() => scheduler.getStatus(execution).startProblem !== undefined);
  let told = 0;
  const stop = followWorkspaceChanges(topic => { if (topic === 'automations') told += 1; });
  const asked = getServerStatus.mock.calls.length;
  await waitUntil(() => getServerStatus.mock.calls.length > asked);
  await nextTurn();
  stop();
  expect(told).toBe(0);
  await scheduler.delete(execution.id);
});

it('stars and moves an automation without starting it anew', async () => {
  await scheduler.start();
  const execution = await create();
  const armed = jest.spyOn(scheduler as unknown as { armExecution: () => void }, 'armExecution');
  expect((await scheduler.update(execution.id, { favorite: true, folder: 'Mail' })).execution).toMatchObject({ favorite: true, folder: 'Mail' });
  expect(armed).not.toHaveBeenCalled();
  expect((await scheduler.list())[0].execution).toMatchObject({ favorite: true });
});
