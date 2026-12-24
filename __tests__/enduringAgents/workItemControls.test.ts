import { createHash } from 'node:crypto';

const submitPersonaFlowDispatchMock = jest.fn();
const getPersonaFlowDispatchMock = jest.fn();
const listPersonaFlowDispatchesMock = jest.fn();
const cancelPersonaFlowDispatchByIdMock = jest.fn();
const reprioritizePersonaWorkItemDispatchesMock = jest.fn();
const movePersonaWorkItemDispatchMock = jest.fn();

jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({
  submitPersonaFlowDispatch: (...args: unknown[]) => submitPersonaFlowDispatchMock(...args),
  getPersonaFlowDispatch: (...args: unknown[]) => getPersonaFlowDispatchMock(...args),
  personaFlowDispatchId: (personaId: string, key: string) => 'dispatch_' + personaId + '_' + key,
  listPersonaFlowDispatches: (...args: unknown[]) => listPersonaFlowDispatchesMock(...args),
  cancelPersonaFlowDispatchById: (...args: unknown[]) => cancelPersonaFlowDispatchByIdMock(...args),
  reprioritizePersonaWorkItemDispatches: (...args: unknown[]) => (
    reprioritizePersonaWorkItemDispatchesMock(...args)
  ),
  movePersonaWorkItemDispatch: (...args: unknown[]) => movePersonaWorkItemDispatchMock(...args),
}));

import {
  assignPersonaWorkItem,
  controlPersonaWorkItem,
  createPersonaWorkItem,
  deletePersonaWorkItem,
  synchronizeAssignedWorkItemFromActivity,
  updatePersonaWorkItem,
} from '@/backend/services/enduringAgents/workItems';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { listTrash } from '@/backend/services/trash';
import { projectPersonaPresentation } from '@/backend/services/enduringAgents/personaPresentation';
import { listPersonaBundle, getPersonaWorkItem } from '@/backend/services/enduringAgents/store';
import type { PersonaActivity, PersonaWorkItem } from '@/shared/types/enduringAgent';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

let workspaceSequence = 0;

function inFreshWorkspace<T>(task: () => T): T {
  workspaceSequence += 1;
  return runWithWorkspace(`work-item-controls-${process.pid}-${workspaceSequence}`, task);
}

function activeDispatch(personaId: string, workItemId: string, id = 'dispatch_task_control') {
  return {
    id,
    personaId,
    state: 'running',
    admission: {
      kind: 'assignment',
      priority: 'normal',
      source: { kind: 'assignment', sourceId: workItemId },
    },
  };
}

function terminalAssignment(
  personaId: string,
  workItemId: string,
  status: 'cancelled' | 'error',
): PersonaActivity {
  const now = Date.now();
  return {
    id: `activity_${status}_${workItemId}`,
    personaId,
    kind: 'assignment',
    source: { kind: 'assignment', sourceId: workItemId },
    status,
    createdAt: now - 2,
    updatedAt: now - 1,
    completedAt: now,
  } as PersonaActivity;
}

async function createTask(label: string): Promise<{ personaId: string; task: PersonaWorkItem }> {
  const { persona } = await createPersonaFromRole({
    name: `Control ${label}`,
    idempotencyKey: `control-${label}`,
  });
  const task = await createPersonaWorkItem({
    personaId: persona.id,
    title: `Handle ${label}`,
    priority: 'normal',
  });
  return { personaId: persona.id, task };
}

describe('Persona Task work controls', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getPersonaFlowDispatchMock.mockResolvedValue(null);
    listPersonaFlowDispatchesMock.mockResolvedValue([]);
    reprioritizePersonaWorkItemDispatchesMock.mockResolvedValue([]);
    movePersonaWorkItemDispatchMock.mockResolvedValue({ found: true, moved: true });
    submitPersonaFlowDispatchMock.mockImplementation(async (
      input: unknown,
      options?: { validateAdmission?: () => Promise<void> },
    ) => {
      await options?.validateAdmission?.();
      return { dispatch: { id: 'dispatch_submitted' }, decision: 'queued', duplicate: false, input };
    });
  });

  it('refuses a Goal version fence on ordinary Tasks rather than promising unsupported fencing', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('not-a-goal');
      await expect(controlPersonaWorkItem(personaId, task.id, 'retry', {
        expectedUpdatedAt: task.updatedAt,
      })).rejects.toThrow('ongoing Goal');
      expect(await getPersonaWorkItem(personaId, task.id)).toEqual(task);
      expect(submitPersonaFlowDispatchMock).not.toHaveBeenCalled();
    });
  });

  it('returns the durable caller attempt receipt after a lost ACK or stale retry', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('caller-attempt');
      const saved = new Map<string, unknown>();
      getPersonaFlowDispatchMock.mockImplementation(async (id: string) => saved.get(id) ?? null);
      submitPersonaFlowDispatchMock.mockImplementationOnce(async (
        input: { idempotencyKey: string; assignmentExpectedUpdatedAt?: number },
        options: { validateAdmission?: () => Promise<void> },
      ) => {
        await options.validateAdmission?.();
        const id = 'dispatch_' + personaId + '_' + input.idempotencyKey;
        saved.set(id, {
          id, workspaceId: 'work-item-controls-' + process.pid + '-' + workspaceSequence,
          personaId,
          idempotencyDigest: createHash('sha256').update(input.idempotencyKey).digest('hex'),
          admission: { kind: 'assignment', source: { kind: 'assignment', sourceId: task.id },
            relationKey: 'persona-task:' + task.id,
            assignmentExpectedUpdatedAt: input.assignmentExpectedUpdatedAt },
          state: 'queued', mailboxItemId: 'mailbox_saved',
        });
        throw new Error('ACK lost after dispatch save');
      });

      const input = { expectedUpdatedAt: task.updatedAt, idempotencyKey: 'caller-1' };
      const recovered = await assignPersonaWorkItem(personaId, task.id, input);
      expect(recovered).toMatchObject({ admission: 'already_queued', dispatchId: expect.any(String) });
      expect(submitPersonaFlowDispatchMock).toHaveBeenCalledTimes(1);

      const changed = await updatePersonaWorkItem(personaId, task.id, {
        title: 'Review changed work', nextAction: 'Inspect the receipt', status: 'in_progress',
      });
      const retry = await assignPersonaWorkItem(personaId, task.id, input);
      expect(retry.dispatchId).toBe(recovered.dispatchId);
      expect(retry.workItem).toMatchObject({ id: task.id, updatedAt: changed.updatedAt });
      expect(submitPersonaFlowDispatchMock).toHaveBeenCalledTimes(1);
      await expect(assignPersonaWorkItem(personaId, task.id, {
        ...input, expectedUpdatedAt: changed.updatedAt,
      })).rejects.toMatchObject({ code: 'PERSONA_DOMAIN_CONFLICT' });
      expect(submitPersonaFlowDispatchMock).toHaveBeenCalledTimes(1);
      await expect(assignPersonaWorkItem(personaId, task.id, {
        ...input, idempotencyKey: 'caller-2',
      })).rejects.toMatchObject({ code: 'PERSONA_WORK_ITEM_STALE' });

      const routed = saved.get(recovered.dispatchId!) as Record<string, unknown>;
      saved.set(recovered.dispatchId!, { ...routed, mailboxItemId: undefined });
      await expect(assignPersonaWorkItem(personaId, task.id, input)).rejects.toMatchObject({
        code: 'PERSONA_WORK_ITEM_ADMISSION_UNCONFIRMED',
        details: { dispatchId: recovered.dispatchId },
      });
      expect(submitPersonaFlowDispatchMock).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['pause', 'blocked'],
    ['stop', 'cancelled'],
  ] as const)('persists %s intent before cancelling and terminal sync preserves %s', async (
    action,
    expectedStatus,
  ) => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask(action);
      const dispatch = activeDispatch(personaId, task.id);
      listPersonaFlowDispatchesMock.mockResolvedValue([dispatch]);
      cancelPersonaFlowDispatchByIdMock.mockImplementationOnce(async () => {
        expect((await getPersonaWorkItem(task.personaId, task.id))?.status).toBe(expectedStatus);
        await synchronizeAssignedWorkItemFromActivity(
          terminalAssignment(personaId, task.id, 'cancelled'),
        );
        return { ...dispatch, state: 'cancelled' };
      });

      const result = await controlPersonaWorkItem(personaId, task.id, action);

      expect(result).toMatchObject({ action, workItem: { status: expectedStatus } });
      expect(cancelPersonaFlowDispatchByIdMock).toHaveBeenCalledWith({
        personaId,
        dispatchId: dispatch.id,
        reason: expect.stringContaining(action === 'pause' ? 'paused' : 'stopped'),
      }, { waitForCompletion: true });
      expect((await getPersonaWorkItem(task.personaId, task.id))?.status).toBe(expectedStatus);
    });
  });

  it('deduplicates a repeated retry but creates a new dispatch identity after failure', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('retry');
      const blocked = await updatePersonaWorkItem(personaId, task.id, { status: 'blocked' });

      const first = await controlPersonaWorkItem(personaId, task.id, 'retry');
      expect(first).toMatchObject({ admission: 'queued', workItem: { status: 'open' } });
      const firstSubmission = submitPersonaFlowDispatchMock.mock.calls[0][0];

      listPersonaFlowDispatchesMock.mockResolvedValue([
        activeDispatch(personaId, task.id, 'dispatch_first_retry'),
      ]);
      const duplicate = await controlPersonaWorkItem(personaId, task.id, 'retry');
      expect(duplicate.admission).toBe('already_queued');
      expect(submitPersonaFlowDispatchMock).toHaveBeenCalledTimes(1);

      listPersonaFlowDispatchesMock.mockResolvedValue([]);
      await synchronizeAssignedWorkItemFromActivity(
        terminalAssignment(personaId, task.id, 'error'),
      );
      const failed = await getPersonaWorkItem(task.personaId, task.id);
      expect(failed).toMatchObject({ status: 'blocked' });
      expect(failed!.updatedAt).toBeGreaterThan(blocked.updatedAt);

      const second = await controlPersonaWorkItem(personaId, task.id, 'retry');
      expect(second).toMatchObject({ admission: 'queued', workItem: { status: 'open' } });
      const secondSubmission = submitPersonaFlowDispatchMock.mock.calls[1][0];
      expect(secondSubmission.idempotencyKey).not.toBe(firstSubmission.idempotencyKey);
      expect(secondSubmission.source).toEqual({ kind: 'assignment', sourceId: task.id });
      expect(secondSubmission.relationKey).toBe(`persona-task:${task.id}`);
    });
  });

  it('starts a stopped Task again when its owner says so', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('stopped');
      await updatePersonaWorkItem(personaId, task.id, { status: 'cancelled' });

      expect(await controlPersonaWorkItem(personaId, task.id, 'retry'))
        .toMatchObject({ admission: 'queued', workItem: { status: 'open' } });
    });
  });

  it('keeps apart what a person paused and what does not get any further', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('paused');
      const stuck = await createPersonaWorkItem({ personaId, title: 'Needs a word' });
      await synchronizeAssignedWorkItemFromActivity(terminalAssignment(personaId, stuck.id, 'error'));
      listPersonaFlowDispatchesMock.mockResolvedValueOnce([activeDispatch(personaId, task.id)]);
      await controlPersonaWorkItem(personaId, task.id, 'pause');

      const summary = async () => new Map(projectPersonaPresentation((await listPersonaBundle(personaId))!).tasks.map(({ id, state, paused }) => [id, { state, paused }]));
      expect(await summary()).toEqual(new Map([
        [task.id, { state: 'blocked', paused: true }],
        [stuck.id, { state: 'blocked', paused: undefined }],
      ]));

      await controlPersonaWorkItem(personaId, task.id, 'retry');
      expect((await summary()).get(task.id)?.paused).toBeUndefined();
      await updatePersonaWorkItem(personaId, task.id, { status: 'blocked' });
      expect((await summary()).get(task.id)?.paused).toBe(true);
    });
  });

  it('lets a person mark a task as done while another one it waits for is open', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task: blocker } = await createTask('open');
      const dependent = await createPersonaWorkItem({ personaId, title: 'Done by hand', dependencyIds: [blocker.id] });
      expect(await updatePersonaWorkItem(personaId, dependent.id, { status: 'completed' })).toMatchObject({ status: 'completed' });
    });
  });

  it('says it when two tasks would wait for each other', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('circle');
      const next = await createPersonaWorkItem({ personaId, title: 'After it', dependencyIds: [task.id] });
      await expect(updatePersonaWorkItem(personaId, task.id, { dependencyIds: [next.id] }))
        .rejects.toMatchObject({ code: 'PERSONA_WORK_ITEM_CIRCLE' });
    });
  });

  it('does not restart blocked work while one of its blockers is unfinished', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task: blocker } = await createTask('blocker');
      const dependent = await createPersonaWorkItem({
        personaId,
        title: 'Wait for blocker',
        dependencyIds: [blocker.id],
      });
      await updatePersonaWorkItem(personaId, dependent.id, { status: 'blocked' });

      await expect(controlPersonaWorkItem(personaId, dependent.id, 'retry'))
        .rejects.toThrow('Finish this Task’s blockers');
      expect(submitPersonaFlowDispatchMock).not.toHaveBeenCalled();
      expect((await getPersonaWorkItem(dependent.personaId, dependent.id))?.status).toBe('blocked');
    });
  });

  it('propagates a changed importance bucket to queued runtime work', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('priority');
      listPersonaFlowDispatchesMock.mockResolvedValue([
        { ...activeDispatch(personaId, task.id), state: 'queued' },
      ]);

      const updated = await updatePersonaWorkItem(personaId, task.id, {
        priority: 'urgent',
        expectedUpdatedAt: task.updatedAt,
      });

      expect(updated.priority).toBe('urgent');
      expect(reprioritizePersonaWorkItemDispatchesMock).toHaveBeenCalledWith({
        personaId,
        workItemId: task.id,
        priority: 'urgent',
      });
    });
  });

  it.each([
    ['move_earlier', 'earlier'],
    ['move_later', 'later'],
  ] as const)('maps %s to a real queued mailbox move %s', async (action, direction) => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask(action);
      listPersonaFlowDispatchesMock.mockResolvedValue([
        { ...activeDispatch(personaId, task.id), state: 'queued' },
      ]);

      const result = await controlPersonaWorkItem(personaId, task.id, action);

      expect(result).toMatchObject({ action, moved: true, workItem: { id: task.id } });
      expect(movePersonaWorkItemDispatchMock).toHaveBeenCalledWith({
        personaId,
        workItemId: task.id,
        direction,
      });
    });
  });

  it('rejects ordinary complete and cancel mutations while work is active', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('active-guards');
      listPersonaFlowDispatchesMock.mockResolvedValue([
        activeDispatch(personaId, task.id),
      ]);

      await expect(updatePersonaWorkItem(personaId, task.id, { status: 'completed' }))
        .rejects.toThrow('still active');
      await expect(updatePersonaWorkItem(personaId, task.id, { status: 'cancelled' }))
        .rejects.toThrow('Use Stop');
      expect(await getPersonaWorkItem(task.personaId, task.id)).toMatchObject({ status: 'open' });
    });
  });

  it('deletes a task that is being worked on by pausing it, and brings it back paused', async () => {
    await inFreshWorkspace(async () => {
      const { personaId, task } = await createTask('delete-running');
      const next = await createPersonaWorkItem({ personaId, title: 'After it', dependencyIds: [task.id] });
      listPersonaFlowDispatchesMock.mockResolvedValue([activeDispatch(personaId, task.id)]);
      cancelPersonaFlowDispatchByIdMock.mockImplementation(async () => {
        listPersonaFlowDispatchesMock.mockResolvedValue([]);
      });

      const entry = await deletePersonaWorkItem(personaId, task.id);
      expect(await listTrash({ kind: 'persona-task', parentId: personaId })).toEqual([entry]);
      expect(cancelPersonaFlowDispatchByIdMock).toHaveBeenCalledTimes(1);
      expect(await getPersonaWorkItem(personaId, task.id)).toBeNull();
      expect(await getPersonaWorkItem(personaId, next.id)).toMatchObject({ dependencyIds: [] });

      await restoreDeletedEntity(entry.id);
      expect(await getPersonaWorkItem(personaId, task.id)).toMatchObject({ title: task.title, status: 'blocked' });
      expect(await getPersonaWorkItem(personaId, next.id)).toMatchObject({ dependencyIds: [task.id] });
    });
  });
});
