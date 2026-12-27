import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { deletedChatsMoved } from '@/backend/execution/flow/conversationTrash';
import { runFlow, type FlowRunInput, type FlowRunResult } from '@/backend/execution/flow/runFlow';
import {
  assignPersonaWorkItem,
  controlPersonaWorkItem,
  createPersonaWorkItem,
  deletePersonaWorkItem,
  getPersonaWorkItem,
  updatePersonaSettings,
  updatePersonaWorkItem,
} from '@/backend/services/enduringAgents';
import {
  claimNextPersonaActivity,
  enqueuePersonaMailboxItem,
  renewPersonaActivityLease,
} from '@/backend/services/enduringAgents/activityRuntime';
import {
  getPersonaFlowDispatch,
  listPersonaFlowDispatches,
  PersonaFlowDispatcher,
  quiescePersonaFlowDispatcher,
  submitPersonaFlowDispatch,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { _setPersonaRuntimeLockProcessBirthProbeForTests } from '@/backend/services/enduringAgents/runtimeLock';
import { getPersonaLease, savePersonaWorkItem } from '@/backend/services/enduringAgents/store';
import { withWorkspaceRecoveryCapture } from '@/backend/services/workspace/workspaceMutationGate';
import type { Persona } from '@/shared/types/enduringAgent';
import { saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { createPersonaFromRole } from './fixtures/personaFactory';

jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));

type Unavailable = 'turned off' | 'busy elsewhere';
const running: Array<() => void> = [];
let sequence = 0;

const hasPassed = (time: number) => waitUntil(() => Date.now() > time);
const finished = (input: FlowRunInput) => ({
  status: 'completed', conversationId: input.conversationId!, runId: input.runId!, outputText: 'done', messages: [], sharedState: {},
}) as unknown as FlowRunResult;

function submit(persona: Persona, key: string, conversationId?: string) {
  return submitPersonaFlowDispatch({
    personaId: persona.id, idempotencyKey: key, kind: 'interactive_chat', source: { kind: 'chat', sourceId: key }, summary: key,
    flowInput: { source: 'api', prompt: key, mode: 'conversation', ...(conversationId ? { conversationId } : {}) },
  });
}

async function chatOf(persona: Persona, id: string) {
  await saveCollectionItem('conversations', id, {
    conversationId: id, flowId: persona.composition!.coreFlowRef, personaTargetId: persona.id, status: 'completed',
    messages: [{ id: `${id}_message`, role: 'user', content: 'Hello', timestamp: 1 }],
  });
}

const fresh = (unavailable: Unavailable, task: (persona: Persona) => Promise<void>) => runWithWorkspace(
  `persona-work-ends-${process.pid}-${++sequence}`,
  async () => {
    const { persona } = await createPersonaFromRole({ name: 'Ada', idempotencyKey: 'work-ends' });
    if (unavailable === 'turned off') await updatePersonaSettings(persona.id, { lifecycleState: 'disabled' });
    else {
      await submit(persona, 'something else');
      await waitUntil(() => running.length === 1);
    }
    try { await task(persona); }
    finally {
      for (const finish of running.splice(0)) finish();
      await quiescePersonaFlowDispatcher(persona.id);
    }
  },
);

beforeEach(() => {
  _setPersonaRuntimeLockProcessBirthProbeForTests(async (pid) => `win32-v2:${pid}`);
  jest.mocked(runFlow).mockReset().mockImplementation(input => new Promise(resolve => {
    running.push(() => resolve(finished(input)));
  }));
});
afterAll(() => _setPersonaRuntimeLockProcessBirthProbeForTests(undefined));

describe.each<Unavailable>(['turned off', 'busy elsewhere'])('work that waits for an agent that is %s', (unavailable) => {
  it('ends with its chat', () => fresh(unavailable, async (persona) => {
    await chatOf(persona, 'conversation_waiting');
    const { dispatch } = await submit(persona, 'question', 'conversation_waiting');

    const { deleted } = await deleteConversations(['conversation_waiting'], 'with-owner-rules', 'only-these');

    expect([...deleted]).toEqual(['conversation_waiting']);
    expect((await getPersonaFlowDispatch(dispatch.id))?.state).toBe('cancelled');
  }));

  it.each([
    ['stopped', (personaId: string, id: string) => controlPersonaWorkItem(personaId, id, 'stop')],
    ['finished', (personaId: string, id: string) => updatePersonaWorkItem(personaId, id, { status: 'completed' })],
    ['deleted', (personaId: string, id: string) => deletePersonaWorkItem(personaId, id)],
  ])('ends with its task that is %s', (_name, end) => fresh(unavailable, async ({ id }) => {
    const task = await createPersonaWorkItem({ personaId: id, title: 'Water the plants' });
    const { dispatchId } = await assignPersonaWorkItem(id, task.id, { idempotencyKey: 'start' });

    await end(id, task.id);

    expect((await getPersonaFlowDispatch(dispatchId!))?.state).toBe('cancelled');
  }));

  it('ends when its blocked task starts again', () => fresh(unavailable, async ({ id }) => {
    const task = await createPersonaWorkItem({ personaId: id, title: 'Water the plants' });
    const { dispatchId } = await assignPersonaWorkItem(id, task.id, { idempotencyKey: 'start' });
    await savePersonaWorkItem({ ...(await getPersonaWorkItem(id, task.id))!, status: 'blocked', updatedAt: Date.now() + 1 });

    await controlPersonaWorkItem(id, task.id, 'retry');

    expect((await getPersonaFlowDispatch(dispatchId!))?.state).toBe('cancelled');
    const waiting = (await listPersonaFlowDispatches(id)).filter(({ state }) => state === 'queued');
    expect(waiting).toHaveLength(1);
  }));
});

it('deletes a chat while its running work still ignores being stopped', () => runWithWorkspace(
  `persona-running-chat-${process.pid}-${++sequence}`,
  async () => {
    const { persona } = await createPersonaFromRole({ name: 'Ada', idempotencyKey: 'running-chat' });
    await chatOf(persona, 'conversation_running');
    await submit(persona, 'question', 'conversation_running');
    await waitUntil(() => running.length === 1);
    const deleting = deleteConversations(['conversation_running'], 'with-owner-rules', 'only-these');

    try {
      const ended = await Promise.race([
        deleting.then(() => true),
        new Promise<false>(resolve => setTimeout(() => resolve(false), 1_000)),
      ]);
      expect(ended).toBe(true);
    } finally {
      for (const finish of running.splice(0)) finish();
      await deleting;
      await quiescePersonaFlowDispatcher(persona.id);
      await deletedChatsMoved();
    }
  },
));

it('looks through the waiting work once, however many chats are deleted', () => fresh('turned off', async (persona) => {
  const ids = ['conversation_one', 'conversation_two', 'conversation_three', 'conversation_four'];
  for (const id of ids) {
    await chatOf(persona, id);
    await submit(persona, id, id);
  }
  const looked = jest.spyOn(PersonaFlowDispatcher.prototype, 'list');
  const { deleted } = await deleteConversations(ids, 'with-owner-rules', 'only-these').finally(() => looked.mockRestore());
  expect(deleted.size).toBe(ids.length);
  expect(looked.mock.calls.length).toBeLessThanOrEqual(1);
  expect((await listPersonaFlowDispatches(persona.id)).every(({ state }) => state === 'cancelled')).toBe(true);
}));

it('goes on with its work when a backup holds writes back for longer than its lease lasts', () => fresh('turned off', async ({ id }) => {
  await updatePersonaSettings(id, { lifecycleState: 'idle' });
  await enqueuePersonaMailboxItem({ personaId: id, idempotencyKey: 'work', kind: 'assignment', source: { kind: 'assignment', sourceId: 'work' } });
  const { lease } = (await claimNextPersonaActivity({ personaId: id, ttlMs: 1_000 }))!;
  const renewed = await withWorkspaceRecoveryCapture(() => hasPassed(lease.expiresAt))
    .then(() => renewPersonaActivityLease({
      workspaceId: getCurrentWorkspace(), personaId: id, activityId: lease.activityId, leaseId: lease.id,
      holderId: lease.holderId, fencingToken: lease.fencingToken, ttlMs: 1_000,
    }));
  expect(renewed.expiresAt).toBeGreaterThan(lease.expiresAt);
}));

it('keeps its lease alive through such a backup by itself', () => runWithWorkspace(`persona-held-${process.pid}`, async () => {
  const { persona } = await createPersonaFromRole({ name: 'Ada', idempotencyKey: 'held' });
  const dispatcher = new PersonaFlowDispatcher({ workspaceId: getCurrentWorkspace(), leaseTtlMs: 1_000, heartbeatIntervalMs: 100 });
  const { dispatch } = await dispatcher.submit({
    personaId: persona.id, idempotencyKey: 'long', kind: 'interactive_chat', source: { kind: 'chat', sourceId: 'long' },
    flowInput: { source: 'api', prompt: 'long', mode: 'conversation' },
  });
  await waitUntil(() => running.length === 1);
  const beforeTheBackup = (await getPersonaLease(persona.id))!;
  await withWorkspaceRecoveryCapture(() => hasPassed(beforeTheBackup.expiresAt + 1_000));
  await waitUntil(async () => (await getPersonaLease(persona.id))!.renewedAt > beforeTheBackup.expiresAt);
  for (const finish of running.splice(0)) finish();
  await waitUntil(async () => !['queued', 'running'].includes((await dispatcher.get(dispatch.id))!.state));
  expect((await dispatcher.get(dispatch.id))?.state).toBe('completed');
  await dispatcher.quiesce(persona.id);
}));
