import { NextRequest } from 'next/server';

import { POST as assignRoute } from '@/app/v1/personas/[personaId]/work-items/[workItemId]/assign/route';
import {
  claimNextPersonaActivity,
  createPersonaWorkItem,
  deletePersonaWorkItem,
  enqueuePersonaMailboxItem,
  getPersonaDeletionTombstone,
  movePersonaToTrash,
  storeMemoryCandidate,
  updatePersonaSettings,
} from '@/backend/services/enduringAgents';
import { getPersona, listMemoryItems, listPersonaWorkItems } from '@/backend/services/enduringAgents/store';
import { getSchedulerService } from '@/backend/services/scheduler';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import { listTrash, TRASH_RETENTION_MS } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { runWithWorkspace } from '@/utils/workspace';

import { createPersonaFromRole } from './fixtures/personaFactory';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));

let sequence = 0;

function withWorkingPersona(task: (personaId: string) => Promise<void>): Promise<void> {
  sequence += 1;
  return runWithWorkspace(`persona-trash-${process.pid}-${sequence}`, async () => {
    const { persona } = await createPersonaFromRole({ name: 'Jim', idempotencyKey: 'persona-trash' });
    await storeMemoryCandidate({
      personaId: persona.id, kind: 'semantic', scope: 'persona', content: 'The office opens at eight.',
      confidence: 0.8, importance: 0.7, trust: 'explicit_user', status: 'active',
      sourceRefs: [{ kind: 'user_statement', id: 'said', observedAt: Date.now() }],
    });
    await createPersonaWorkItem({ personaId: persona.id, title: 'Answer the mail' });
    await enqueuePersonaMailboxItem({
      personaId: persona.id, idempotencyKey: 'work', kind: 'assignment',
      source: { kind: 'assignment', sourceId: 'work' }, summary: 'Work',
    });
    expect(await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 30_000 })).not.toBeNull();
    await task(persona.id);
  });
}

describe('deleting an agent with memory', () => {
  it('works while it is working, and Undo brings it back with all it knew', () => withWorkingPersona(async (personaId) => {
    const entry = await movePersonaToTrash(personaId);
    expect(entry).toMatchObject({ kind: 'persona', itemId: personaId, label: 'Jim' });
    expect(await getPersona(personaId)).toBeNull();

    await restoreDeletedEntity(entry.id);
    expect(await getPersona(personaId)).toMatchObject({ name: 'Jim', lifecycleState: 'idle' });
    expect(await listMemoryItems(personaId)).toHaveLength(1);
    expect(await listPersonaWorkItems(personaId)).toHaveLength(1);
    expect(await listTrash({ kind: 'persona' })).toEqual([]);
  }));

  it('lets its automations rest until it is back, and says how many', () => withWorkingPersona(async (personaId) => {
    const scheduler = getSchedulerService();
    const { execution, error } = await scheduler.create({
      name: 'Morning mail', enabled: true, personaId, flowId: 'flow-1', prompt: 'Read the mail',
      trigger: { type: 'schedule', cron: '0 9 * * *' },
    });
    expect(error).toBeUndefined();
    expect(scheduler.getStatus(execution!).armed).toBe(true);

    const entry = await movePersonaToTrash(personaId);
    expect(entry.counts).toEqual({ automations: 1 });
    expect(scheduler.getStatus(execution!).armed).toBe(false);
    expect((await missingTargets([execution!])).get(execution!.id)).toMatchObject({ kind: 'memory', trashId: entry.id });

    await restoreDeletedEntity(entry.id);
    expect(scheduler.getStatus(execution!).armed).toBe(true);
    expect((await missingTargets([execution!])).size).toBe(0);
    await scheduler.delete(execution!.id);
  }));

  it('erases everything it owns once the trash lets go of it', () => withWorkingPersona(async (personaId) => {
    const task = await createPersonaWorkItem({ personaId, title: 'Deleted before' });
    await deletePersonaWorkItem(personaId, task.id);
    expect(await listTrash({ kind: 'persona-task', ownerId: personaId })).toHaveLength(1);
    await movePersonaToTrash(personaId);

    const now = Date.now.bind(Date);
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now() + TRASH_RETENTION_MS + 1);
    try {
      expect(await listTrash({ kind: 'persona' })).toEqual([]);
      expect(await getPersonaDeletionTombstone(personaId)).toMatchObject({ status: 'completed' });
      expect(await listMemoryItems(personaId)).toEqual([]);
    } finally {
      clock.mockRestore();
    }
    expect(await listTrash()).toEqual([]);
  }));

  it('takes work for a turned-off agent', () => withWorkingPersona(async (personaId) => {
    const task = await createPersonaWorkItem({ personaId, title: 'Later' });
    await updatePersonaSettings(personaId, { lifecycleState: 'disabled' });
    const response = await assignRoute(
      new NextRequest(`http://localhost:4200/v1/personas/${personaId}/work-items/${task.id}/assign`, {
        method: 'POST',
        headers: { host: 'localhost:4200', 'content-type': 'application/json' },
        body: JSON.stringify({ expectedUpdatedAt: task.updatedAt, idempotencyKey: 'start' }),
      }),
      { params: Promise.resolve({ personaId, workItemId: task.id }) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ admission: 'queued' });
  }));
});
