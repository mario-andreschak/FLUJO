import { drainHarnessProfile, observeHarnessConversation, startHarnessWorker } from '@/backend/services/harness/worker';
import { listHarnessProfiles } from '@/backend/services/harness/profiles';
import { createHarnessRun, promoteHarnessRun } from '@/backend/services/harness/service';
import { driveHarnessRun } from '@/backend/services/harness/driver';
import { HarnessError } from '@/backend/services/harness/errors';
import { harnessDigest, withHarnessExecution, type HarnessExecutionScope } from '@/backend/services/harness/executionScope';
import { HarnessPolicySchema, type HarnessProfile } from '@/shared/types/harnessIntegration';
import type { HarnessRun } from '@/shared/types/harness';
import type { SharedState } from '@/backend/execution/flow/types';

const mockData = new Map<string, unknown>();
let mockProfile: HarnessProfile;
const mockTurns = new Map<string, unknown>();
let mockRun: HarnessRun | undefined;
jest.mock('@/utils/storage/backend', () => ({
  loadCollectionItem: jest.fn(async (collection, id, fallback) => structuredClone(mockData.get(`${collection}/${id}`) ?? fallback)),
  saveCollectionItem: jest.fn(async (collection, id, value) => { mockData.set(`${collection}/${id}`, structuredClone(value)); }),
  deleteCollectionItem: jest.fn(async (collection, id) => mockData.delete(`${collection}/${id}`)),
}));
jest.mock('@/utils/workspace', () => ({ getCurrentWorkspace: () => 'test', workspaceCacheKey: (key: string) => key, runWithWorkspace: async (_workspace: string, task: () => unknown) => task() }));
jest.mock('@/backend/services/workspace/workerMode', () => ({ isWorkerMode: () => false }));
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({ withWorkspaceRuntimeLock: jest.fn(async (name, task) => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error('Invalid runtime lock id');
  return task({ assertOwned: async () => {} });
}) }));
jest.mock('@/backend/services/enduringAgents/store', () => ({
  getPersona: jest.fn(async () => null),
  getBehaviorBinding: jest.fn(async () => null),
  getBehaviorRevision: jest.fn(async () => null),
  getRoleVersion: jest.fn(async () => null),
}));
jest.mock('@/backend/services/harness/profiles', () => ({
  listHarnessProfiles: jest.fn(async () => []),
  getHarnessProfile: async () => mockProfile && structuredClone(mockProfile),
  harnessProfilesForTarget: async () => [structuredClone(mockProfile)],
  updateHarnessProfile: async (_id: string, change: (profile: HarnessProfile) => void) => { change(mockProfile); },
}));
jest.mock('@/backend/services/harness/examples', () => ({ ...jest.requireActual('@/backend/services/harness/examples'),
  findRecordedTurn: async ({ messageId }: { messageId: string }) => mockTurns.get(messageId) }));
jest.mock('@/backend/services/harness/history', () => ({ hasSeenHarnessTask: async () => false }));
jest.mock('@/backend/services/harness/errors', () => ({ ...jest.requireActual('@/backend/services/harness/errors'), assertHarnessEnabled: async () => {} }));
jest.mock('@/backend/services/harness/service', () => ({
  createHarnessRun: jest.fn(async ({ id, input }) => (mockRun = { id, input, status: 'pending' } as HarnessRun)),
  promoteHarnessRun: jest.fn(async () => ({ ...mockRun!, activatedVersionId: 'version-2' })),
}));
jest.mock('@/backend/services/harness/runStore', () => ({ loadHarnessRun: async () => structuredClone(mockRun) }));
jest.mock('@/backend/services/harness/driver', () => ({
  driveHarnessRun: jest.fn(async () => { mockRun = { ...mockRun!, status: 'completed', decision: { eligible: true, reasons: ['better'], checked: 2 } }; }),
}));

beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); mockData.clear(); mockRun = undefined; mockTurns.clear();
  mockProfile = { id: 'profile', target: { kind: 'flow', flowId: 'flow', nodeId: 'agent' },
    policy: HarnessPolicySchema.parse({ automatic: true, modelId: 'luna', cooldownMinutes: 1 }),
    updatedAt: 1, activeVersionId: 'version-1', versions: [], events: [] };
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });
function turn(task: string, ephemeral = false) {
  return { status: 'completed', flowId: 'flow', ephemeral, conversationId: 'conversation', logicalRunId: `run-${task}`,
    messages: [{ id: task, role: 'user', content: task }, { role: 'assistant', content: 'Result' }] } as SharedState;
}
async function evidence(nextRunAt = 0) {
  for (const task of ['one', 'two', 'three', 'four']) {
    mockTurns.set(task, { input: task, tools: [], messages: turn(task).messages.slice(0, 1) });
    await observeHarnessConversation(turn(task), { source: 'chat' });
  }
  const queue = mockData.get('harness-queues/profile') as { nextRunAt: number };
  queue.nextRunAt = nextRunAt;
}

it('automatically splits fresh tasks before proposing, evaluates and activates without a page open', async () => {
  await evidence();
  await drainHarnessProfile(mockProfile);
  expect(createHarnessRun).toHaveBeenCalledTimes(1);
  const [request, automatic] = jest.mocked(createHarnessRun).mock.calls[0];
  expect((request as { input: HarnessRun['input'] }).input.cases.map(item => item.split)).toEqual(['train', 'holdout', 'train', 'holdout']);
  expect(automatic?.profileId).toBe(mockProfile.id);
  expect((request as { input: HarnessRun['input'] }).input.cases.map(item => item.source)).toEqual(['chat', 'chat', 'chat', 'chat']);
  expect(driveHarnessRun).toHaveBeenCalledTimes(1);
  expect(promoteHarnessRun).toHaveBeenCalledTimes(1);
  expect(mockProfile.events.at(-1)?.action).toBe('generation_accepted');
  expect(mockData.get('harness-queues/profile')).toEqual({ pending: [], nextRunAt: expect.any(Number) });
});

it('does not count repeated tasks or evaluation runs as new conversation evidence', async () => {
  await observeHarnessConversation(turn('same'), { source: 'chat' });
  await observeHarnessConversation(turn('same'), { source: 'chat' });
  await observeHarnessConversation(turn('ephemeral', true), { source: 'chat' });
  await withHarnessExecution({} as HarnessExecutionScope, () => observeHarnessConversation(turn('evaluation'), { source: 'chat' }));
  const queue = mockData.get('harness-queues/profile') as { pending: string[] };
  expect(queue.pending).toHaveLength(1);
  await drainHarnessProfile(mockProfile);
  expect(createHarnessRun).not.toHaveBeenCalled();
});

it('records this turn source instead of a scheduled conversation origin and rejects unknown legacy sources', async () => {
  await observeHarnessConversation({ ...turn('resumed'), source: 'schedule' }, { source: 'chat' });
  await observeHarnessConversation(turn('unknown'));
  const observations = [...mockData.entries()].filter(([key]) => key.startsWith('harness-observations/'));
  expect(observations).toHaveLength(1);
  expect(observations[0][1]).toMatchObject({ source: 'chat' });
});

it('resumes a durable job identity and does not mint another experiment after a restart', async () => {
  await evidence();
  const queue = mockData.get('harness-queues/profile') as { pending: string[]; job?: unknown };
  queue.job = { id: 'persisted-job', observations: queue.pending.splice(0, 4) };
  mockRun = { id: 'persisted-job', status: 'pending' } as HarnessRun;
  await drainHarnessProfile(mockProfile);
  expect(createHarnessRun).not.toHaveBeenCalled();
  expect(driveHarnessRun).toHaveBeenCalledWith('persisted-job');
});

it('does nothing for a step whose automatic improvement is off', async () => {
  await evidence();
  mockProfile.policy.automatic = false;
  await drainHarnessProfile(mockProfile);
  expect(createHarnessRun).not.toHaveBeenCalled();
});

it.each([
  ['the test failed', { status: 'failed', errorCode: 'ai-sign-in' }, 'generation_stopped', 'ai-sign-in'],
  ['the present instructions are best', { status: 'completed', decision: { eligible: false, reasons: ['present-is-best'] } }, 'generation_retained', undefined],
  ['nothing new was there to check it on', { status: 'completed', decision: { eligible: true, reasons: ['better'], checked: 0 } }, 'generation_retained', undefined],
])('keeps the present instructions and says why when %s', async (_name, end, action, code) => {
  await evidence();
  jest.mocked(driveHarnessRun).mockImplementationOnce(async () => { mockRun = { ...mockRun!, ...end } as HarnessRun; });
  await drainHarnessProfile(mockProfile);
  expect(promoteHarnessRun).not.toHaveBeenCalled();
  expect(mockProfile.events.at(-1)?.action).toBe(action);
  expect(mockProfile.lastErrorCode).toBe(code);
});

it('leaves instructions alone that a person changed while the test ran', async () => {
  await evidence();
  jest.mocked(promoteHarnessRun).mockRejectedValueOnce(new HarnessError('Changed.', 409, 'agent-changed'));
  await drainHarnessProfile(mockProfile);
  expect(mockProfile).toMatchObject({ lastErrorCode: 'agent-changed' });
  expect(mockData.get('harness-queues/profile')).toEqual({ pending: [], nextRunAt: expect.any(Number) });
});

it('keeps a round that could not finish and goes on with the same test later', async () => {
  await evidence();
  jest.mocked(driveHarnessRun).mockResolvedValueOnce();
  expect(await drainHarnessProfile(mockProfile)).toBe(false);
  expect(await drainHarnessProfile(mockProfile)).toBe(true);
  expect(createHarnessRun).toHaveBeenCalledTimes(1);
  expect(promoteHarnessRun).toHaveBeenCalledTimes(1);
});

it('keeps where a request is saved instead of a copy of the chat, and drops it when the person deleted that chat', async () => {
  await evidence();
  const waiting = [...mockData.entries()].filter(([key]) => key.startsWith('harness-observations/')).map(([, value]) => value);
  expect(waiting).toHaveLength(4);
  for (const item of waiting) {
    expect(item).toMatchObject({ from: { conversationId: 'conversation' } });
    expect(item).not.toHaveProperty('messages');
  }
  mockTurns.delete('two');
  await drainHarnessProfile(mockProfile);
  const [request, automatic] = jest.mocked(createHarnessRun).mock.calls[0];
  expect((request as { input: HarnessRun['input'] }).input.cases.map(item => item.input)).toEqual(['one', 'three', 'four']);
  expect(Object.values(automatic!.turns).map(item => item.messages?.length)).toEqual([1, 1, 1]);
});

it('keeps the history of a request that is saved nowhere else', async () => {
  await observeHarnessConversation(turn('called', true), { source: 'subflow', completedBehaviorCall: true });
  const [, item] = [...mockData.entries()].find(([key]) => key.startsWith('harness-observations/'))!;
  expect(item).toMatchObject({ messages: [{ id: 'called' }], tools: [] });
});

it('leaves nothing behind when the agent is deleted while a round is at work', async () => {
  await evidence();
  const profile = mockProfile;
  jest.mocked(driveHarnessRun).mockImplementationOnce(async () => {
    mockData.clear();
    mockRun = undefined;
    (mockProfile as HarnessProfile | undefined) = undefined;
  });
  await drainHarnessProfile(profile);
  expect([...mockData.keys()]).toEqual([]);
});

it('takes requests of any length', async () => {
  await observeHarnessConversation(turn('x'.repeat(50_000)), { source: 'chat' });
  expect((mockData.get('harness-queues/profile') as { pending: string[] }).pending).toHaveLength(1);
});

describe('the background worker', () => {
  const passTime = (ms: number) => jest.advanceTimersByTimeAsync(ms);
  const forget = () => {
    const state = globalThis as typeof globalThis & { __flujoHarnessWorkers: Map<string, unknown>; __flujoHarnessRounds: Set<string> };
    state.__flujoHarnessWorkers.clear(); state.__flujoHarnessRounds.clear();
  };
  beforeEach(() => {
    forget();
    jest.mocked(listHarnessProfiles).mockImplementation(async () => [structuredClone(mockProfile)]);
  });
  afterEach(() => {
    forget();
    jest.mocked(listHarnessProfiles).mockResolvedValue([]);
  });

  it('looks once at the start and then waits for evidence, without looking again every minute', async () => {
    startHarnessWorker();
    await passTime(60 * 60_000);
    expect(listHarnessProfiles).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('wakes exactly when the quiet time after the fourth task is over', async () => {
    await evidence(Date.now() + 60_000);
    await passTime(59_000);
    expect(createHarnessRun).not.toHaveBeenCalled();
    await passTime(1_000);
    expect(createHarnessRun).toHaveBeenCalledTimes(1);
    expect(mockProfile.events.at(-1)?.action).toBe('generation_accepted');
    const looked = jest.mocked(listHarnessProfiles).mock.calls.length;
    await passTime(24 * 60 * 60_000);
    expect(listHarnessProfiles).toHaveBeenCalledTimes(looked);
  });

  it('tries again with longer and longer pauses while it cannot work', async () => {
    jest.mocked(listHarnessProfiles).mockRejectedValue(new Error('busy'));
    startHarnessWorker();
    await passTime(60_000 + 120_000 + 240_000);
    expect(listHarnessProfiles).toHaveBeenCalledTimes(4);
    jest.mocked(listHarnessProfiles).mockImplementation(async () => [structuredClone(mockProfile)]);
    await evidence();
    await passTime(480_000);
    expect(createHarnessRun).toHaveBeenCalledTimes(1);
  });

  it('works on the other profiles while one is held by another FLUJO', async () => {
    await evidence();
    const { withWorkspaceRuntimeLock } = jest.requireMock('@/backend/services/enduringAgents/runtimeLock') as { withWorkspaceRuntimeLock: jest.Mock };
    const free = withWorkspaceRuntimeLock.getMockImplementation()!;
    const other = { ...structuredClone(mockProfile), id: 'held' };
    mockData.set('harness-queues/held', { pending: ['a', 'b', 'c', 'd'], nextRunAt: 0 });
    jest.mocked(listHarnessProfiles).mockImplementation(async () => [other, structuredClone(mockProfile)]);
    const heldLock = harnessDigest({ lock: 'drain', id: 'held' });
    withWorkspaceRuntimeLock.mockImplementation(async (name: string, ...rest: unknown[]) => {
      if (name.includes(heldLock)) throw new Error('held');
      return free(name, ...rest);
    });
    startHarnessWorker();
    for (let turns = 0; turns < 50; turns += 1) await passTime(1);
    withWorkspaceRuntimeLock.mockImplementation(free);
    expect(createHarnessRun).toHaveBeenCalledTimes(1);
    expect(jest.mocked(createHarnessRun).mock.calls[0][1]?.profileId).toBe('profile');
  });

  it('rests without spinning when an active Persona loses the targeted step', async () => {
    mockProfile.target = { kind: 'persona', personaId: 'nora', behaviorId: 'b1', nodeId: 'removed-step' };
    await evidence();
    const { getPersona } = await import('@/backend/services/enduringAgents/store');
    jest.mocked(getPersona).mockResolvedValue({
      id: 'nora', lifecycleState: 'idle', provisioningState: 'ready',
    } as never);
    jest.mocked(createHarnessRun).mockRejectedValueOnce(new HarnessError('Step gone.', 404, 'step-gone'));
    startHarnessWorker();
    for (let turns = 0; turns < 20; turns += 1) await passTime(1);
    expect(createHarnessRun).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(mockData.get('harness-queues/profile')).toMatchObject({ waitingForTarget: true });
    expect((mockData.get('harness-queues/profile') as { pending: string[] }).pending).toHaveLength(4);
  });
});

it('keeps every task that waits, and tests the newest ones first', async () => {
  for (let index = 0; index < 300; index += 1) {
    const task = `task ${index}`;
    mockTurns.set(task, { input: task, tools: [], messages: turn(task).messages.slice(0, 1) });
    await observeHarnessConversation(turn(task), { source: 'chat' });
  }
  const queue = mockData.get('harness-queues/profile') as { pending: string[]; nextRunAt: number };
  expect(queue.pending).toHaveLength(300);
  const kept = [...mockData.entries()].filter(([key]) => key.startsWith('harness-observations/')).map(([, value]) => (value as { input: string }).input);
  expect(kept).toHaveLength(300);
  expect(kept).toContain('task 0');
  queue.nextRunAt = 0;
  await drainHarnessProfile(mockProfile);
  const [request] = jest.mocked(createHarnessRun).mock.calls[0];
  expect((request as { input: HarnessRun['input'] }).input.cases.map(item => item.input).sort()).toEqual(['task 296', 'task 297', 'task 298', 'task 299']);
  expect((mockData.get('harness-queues/profile') as { pending: string[] }).pending).toHaveLength(296);
});

it('wakes the background worker only when a turn queues new evidence', async () => {
  const workers = (globalThis as typeof globalThis & { __flujoHarnessWorkers: Map<string, unknown> }).__flujoHarnessWorkers;
  workers.clear();
  mockProfile.policy.automatic = false;
  await observeHarnessConversation(turn('no automatic profile'), { source: 'chat' });
  expect(workers.has('test')).toBe(false);
  mockProfile.policy.automatic = true;
  await observeHarnessConversation(turn('fresh'), { source: 'chat' });
  expect(workers.has('test')).toBe(true);
  workers.clear();
  await observeHarnessConversation(turn('fresh'), { source: 'chat' });
  expect(workers.has('test')).toBe(false);
});
