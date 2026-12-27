/**
 * The jobs that look for open work every minute (Human steps, chat goals, workflows, teams, meetings, Persona goals)
 * read no file while there is none, however much finished work is saved. The hourly jobs rest until something is saved.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('flujo-factory/team', () => ({}), { virtual: true });
jest.mock('@/backend/services/mcp', () => ({ mcpService: {} }));
type ContinueHumanTask = typeof import('@/backend/services/humanTasks/continueHumanTask')['continueHumanTask'];
const continueHumanTask = jest.fn<ReturnType<ContinueHumanTask>, Parameters<ContinueHumanTask>>(async () => ({ status: 'continued' }));
jest.mock('@/backend/services/humanTasks/continueHumanTask', () => ({
  continueHumanTask: (...args: Parameters<ContinueHumanTask>) => continueHumanTask(...args),
}));
const mockLearnRunOwner = jest.fn();
const mockIsEncryptionLocked = jest.fn();
const mockStartChatDelivery = jest.fn();
const mockOpenConversationIndex = jest.fn();
jest.mock('@/backend/execution/flow/runOwner', () => ({
  ...jest.requireActual('@/backend/execution/flow/runOwner'),
  learnRunOwner: (...args: unknown[]) => mockLearnRunOwner(...args),
}));
jest.mock('@/utils/encryption/secure', () => ({
  ...jest.requireActual('@/utils/encryption/secure'),
  isEncryptionLocked: (...args: unknown[]) => mockIsEncryptionLocked(...args),
}));
jest.mock('@/backend/execution/flow/chatDelivery', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatDelivery'),
  startChatDelivery: (...args: unknown[]) => mockStartChatDelivery(...args),
}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  ...jest.requireActual('@/backend/execution/flow/conversationIndex'),
  openConversationIndex: (...args: unknown[]) => mockOpenConversationIndex(...args),
}));

import { resumeInterruptedWorkflowRuns } from '@/backend/execution/flow/ultracode/workflowEngine';
import { saveWorkflowRun, type WorkflowRunRecord } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { sweepChatGoals } from '@/backend/services/chatGoals/chatGoalRuntime';
import { mutateChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { reconcilePersonaGoals, stopPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { runPersonaRuntimeRetentionSweep } from '@/backend/services/enduringAgents/personaRuntimeRetentionRollout';
import { createPersonaWorkItem } from '@/backend/services/enduringAgents/workItems';
import { meetingEngine } from '@/backend/execution/meeting';
import { bringToRoom } from '@/backend/execution/meeting/room/meetingRoom';
import { createMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { getHumanTaskEntry, putHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { sweepHumanTasks } from '@/backend/services/humanTasks/humanTaskSweep';
import { tidyUpWhenDiskIsShort } from '@/backend/services/storageCare';
import { expireMcpRemoteTasks } from '@/backend/services/mcp/remoteTaskStore';
import { goOnAfterRestart } from '@/backend/services/pendingInputs/goOnAfterRestart';
import { sweepUltrateamRuntime } from '@/backend/services/ultrateam';
import { createUltrateamRecord, type UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { createPersonaFromRole } from '../../enduringAgents/fixtures/personaFactory';
import { waitUntil } from '../../helpers/waitFor';
import type { ChatGoal } from '@/shared/types/chatGoal';
import { lookWhenSaved } from '@/utils/storage/lookWhenSaved';
import { listKnownWorkspaceNames } from '@/utils/workspace';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';

let root: string;
const previousRoot = process.env.FLUJO_DATA_DIR;
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-idle-sweeps-'));
  process.env.FLUJO_DATA_DIR = root;
});
afterAll(async () => {
  stopPersonaGoalRuntime();
  if (previousRoot === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previousRoot;
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
afterEach(() => { jest.restoreAllMocks(); });

const at = Date.now() - 60_000;
const goal = (id: string, state: ChatGoal['state']): ChatGoal => ({
  id, conversationId: id, text: 'Done', state, createdAt: at, updatedAt: at, rounds: 1, quietRounds: 0, failedRounds: 0,
});
const run = (id: string, status: WorkflowRunRecord['status']) => ({
  version: 1, runId: id, conversationId: 'chat', script: '', meta: { name: id }, args: null, budgetTotal: null, status, calls: [],
  enteredPhases: [], logs: [], helpersStarted: 0, goAheadAt: 1000, usage: {}, ownerId: 'gone', executions: 1, createdAt: at, updatedAt: at,
}) as unknown as WorkflowRunRecord;
const team = (id: string, status: UltrateamRecord['status']): UltrateamRecord => ({
  teamId: id, conversationId: `chat-${id}`, goal: 'Write it', status, members: [], createdAt: at, updatedAt: at, finishedAt: at,
});

async function sweepAll(): Promise<void> {
  await listKnownWorkspaceNames();
  await sweepHumanTasks();
  await sweepChatGoals();
  await resumeInterruptedWorkflowRuns();
  await sweepUltrateamRuntime();
  await meetingEngine.healMeetings();
  await reconcilePersonaGoals();
  await expireMcpRemoteTasks();
  await tidyUpWhenDiskIsShort();
  await lookWhenSaved('Persona runtime retention', () => runPersonaRuntimeRetentionSweep());
}

it('reads nothing once it knows that all saved work is finished', async () => {
  for (const id of ['one', 'two', 'three']) {
    await mutateChatGoal(id, () => ({ goal: goal(id, 'achieved'), result: undefined }));
    await saveWorkflowRun(run(id, 'completed'));
    await createUltrateamRecord(team(id, 'finished'));
    const meeting = await createMeeting({ title: id, openingPrompt: 'Talk.', participants: ['Ann', 'Bob'].map((name) => ({ name, flowId: 'flow' })) });
    await saveMeeting({ ...meeting, status: 'completed' });
    await bringToRoom(meeting.id);
  }
  await putHumanTaskEntry({
    requestId: 'answered', conversationId: 'one', nodeId: 'ask', title: 'Ask', mode: 'approval', status: 'applied',
    createdAt: new Date(at).toISOString(), expiresAt: new Date(at).toISOString(), finishedAt: new Date(at).toISOString(),
  } as never);
  const { persona } = await createPersonaFromRole({ name: 'Ada', idempotencyKey: 'idle-sweeps' });
  await createPersonaWorkItem({ personaId: persona.id, title: 'Tidy up' });
  await reconcilePersonaGoals(persona.id);
  await sweepAll();

  const calls: string[] = [];
  for (const name of ['readFile', 'readdir', 'open', 'stat', 'lstat', 'writeFile'] as const) {
    const real = (fs[name] as (...args: unknown[]) => unknown).bind(fs);
    jest.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
      if (String(args[0]).startsWith(root)) calls.push(`${name} ${path.relative(root, String(args[0]))}`);
      return real(...args);
    }) as never);
  }
  await waitUntil(async () => {
    calls.length = 0;
    await sweepAll();
    return calls.length === 0;
  }, { waitingFor: 'the one look for meetings without a chat' });
  await sweepAll();
  expect(calls).toEqual([]);
});

it('looks through a large finished chat index in short turns', async () => {
  let clock = performance.now();
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  mockLearnRunOwner.mockResolvedValue(undefined);
  mockIsEncryptionLocked.mockResolvedValue(false);
  mockStartChatDelivery.mockResolvedValue(undefined);
  const rows = new Map(Array.from({ length: 5_000 }, (_item, index) => {
    const id = `finished-${index}`;
    return [id, { id, title: id, status: 'completed', createdAt: index, updatedAt: index }];
  }));
  mockOpenConversationIndex.mockResolvedValue({
    ids: () => rows.keys(),
    get: (id: string) => { clock += 0.02; return rows.get(id); },
  } as never);
  let yielded = false;
  const observer = setImmediate(() => { yielded = true; });
  await goOnAfterRestart({ full: false });
  clearImmediate(observer);
  expect(yielded).toBe(true);
});

it('still finds a step whose time is up', async () => {
  await putHumanTaskEntry({
    requestId: 'late', conversationId: 'two', nodeId: 'ask', title: 'Ask', mode: 'approval', status: 'waiting',
    createdAt: new Date(at).toISOString(), expiresAt: new Date(at).toISOString(),
  } as never);
  expect((await sweepHumanTasks()).continued).toBe(1);
  expect(continueHumanTask).toHaveBeenCalledWith('two', expect.objectContaining({ requestId: 'late' }));
});

it('rebuilds a missing Human step list entry from the saved chat', async () => {
  await saveItem('conversations/missing-index' as StorageKey, {
    conversationId: 'missing-index',
    flowId: 'review',
    status: 'awaiting_tool_approval',
    messages: [],
    pendingToolCalls: [{ id: 'held-call' }],
    humanTask: {
      requestId: 'missing-request',
      toolCallId: 'held-call',
      nodeId: 'review',
      mode: 'approval',
      title: 'Check it',
      prompt: 'Ready?',
      outputVariable: 'review',
      onReject: 'stop',
      onTimeout: 'stop',
      digest: 'sha256:test',
      createdAt: new Date(at).toISOString(),
    },
  } as never);

  await sweepHumanTasks(new Date(), { full: true });

  expect(await getHumanTaskEntry('missing-request')).toMatchObject({
    conversationId: 'missing-index',
    status: 'waiting',
  });
});

it('starts later due steps while an earlier run is still working', async () => {
  let release!: () => void;
  continueHumanTask.mockImplementation(async (conversationId: string) => {
    if (conversationId !== 'held') return { status: 'continued' };
    return await new Promise<{ status: 'continued' }>((resolve) => {
      release = () => resolve({ status: 'continued' });
    });
  });
  await putHumanTaskEntry({
    requestId: 'held', conversationId: 'held', nodeId: 'ask', title: 'Ask', mode: 'approval', status: 'waiting',
    createdAt: new Date(at + 1).toISOString(), expiresAt: new Date(at).toISOString(),
  } as never);
  await putHumanTaskEntry({
    requestId: 'next', conversationId: 'next', nodeId: 'ask', title: 'Ask', mode: 'approval', status: 'waiting',
    createdAt: new Date(at + 2).toISOString(), expiresAt: new Date(at).toISOString(),
  } as never);

  const sweeping = sweepHumanTasks();
  await waitUntil(() => continueHumanTask.mock.calls.some(([conversationId]) => conversationId === 'held'), { waitingFor: 'the first due Human step' });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    expect(continueHumanTask).toHaveBeenCalledWith('next', expect.objectContaining({ requestId: 'next' }));
  } finally {
    release();
    await sweeping;
  }
});
