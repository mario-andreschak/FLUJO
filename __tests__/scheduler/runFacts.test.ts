import { nextTurn, waitForCalls, waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
import { SchedulerService } from '@/backend/services/scheduler';
import type { RunRecord, TriggerFirePayload } from '@/shared/types/plannedExecution';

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
  ['authentication_error', { kind: 'ai-signed-out', modelId: 'model-b' }],
  ['rate_limit_exceeded', { kind: 'ai-limit', modelId: 'model-b' }],
  ['api_error', undefined],
])('saves which AI has to be looked at when a run fails with %s', async (code, reason) => {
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
  ['connected', false, undefined],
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

it('stars and moves an automation without starting it anew', async () => {
  await scheduler.start();
  const execution = await create();
  const armed = jest.spyOn(scheduler as unknown as { armExecution: () => void }, 'armExecution');
  expect((await scheduler.update(execution.id, { favorite: true, folder: 'Mail' })).execution).toMatchObject({ favorite: true, folder: 'Mail' });
  expect(armed).not.toHaveBeenCalled();
  expect((await scheduler.list())[0].execution).toMatchObject({ favorite: true });
});
