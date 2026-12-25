/** A start repairs what the last one left half done, and leaves finished work closed: it can be years of records. */
import { promises as fs } from 'fs';
import {
  claimNextPersonaActivity,
  completePersonaActivity,
  enqueuePersonaMailboxItem,
  getPersona,
  getPersonaLease,
  listPersonas,
  listPersonasToReconcile,
  reconcilePersonaRoleBehaviors,
  savePersonaWorkItem,
  startPersonaGoalRuntime,
  stopPersonaGoalRuntime,
} from '@/backend/services/enduringAgents';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { invalidatePersonaRecordCache } from '@/backend/services/enduringAgents/personaRecordCache';
import { saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

let workspaces = 0;
const inFreshWorkspace = (task: () => Promise<void>) => runWithWorkspace(`start-open-work-${process.pid}-${workspaces += 1}`, task);

async function begin(personaId: string) {
  await enqueuePersonaMailboxItem({
    personaId, idempotencyKey: 'work', kind: 'assignment', source: { kind: 'assignment', sourceId: 'ticket' }, summary: 'Write the letter.',
  });
  return (await claimNextPersonaActivity({ personaId, ttlMs: 60_000 }))!;
}

async function finish(personaId: string): Promise<void> {
  const { lease, activity } = await begin(personaId);
  await completePersonaActivity({
    workspaceId: lease.workspaceId, personaId, activityId: activity.id, leaseId: lease.id, holderId: lease.holderId,
    fencingToken: lease.fencingToken, status: 'completed',
  });
  await savePersonaWorkItem({
    schemaVersion: 1, id: `work_of_${personaId}`, personaId, title: 'The letter', status: 'completed', priority: 'normal', dependencyIds: [],
    createdAt: 1, updatedAt: 2, completedAt: 2,
  });
}

const RECORDS = [
  ENDURING_AGENT_COLLECTIONS.activities, ENDURING_AGENT_COLLECTIONS.mailboxItems, ENDURING_AGENT_COLLECTIONS.memoryItems, ENDURING_AGENT_COLLECTIONS.workItems,
];

/** The records of work and memories that `task` opens. */
async function recordsOpenedBy(task: () => Promise<unknown>): Promise<string[]> {
  for (const persona of await listPersonas()) RECORDS.forEach((collection) => invalidatePersonaRecordCache(collection, persona.id));
  const spies = [jest.spyOn(fs, 'open'), jest.spyOn(fs, 'readFile')];
  try {
    await task();
    return spies.flatMap((spy) => spy.mock.calls.map(([file]) => String(file).replace(/\\/g, '/')))
      .filter((file) => RECORDS.some((collection) => file.includes(`/db/${collection}/`)));
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

it('repairs only the Personas whose last work may not have ended', async () => {
  await inFreshWorkspace(async () => {
    for (const id of ['persona_done', 'persona_new', 'persona_working', 'persona_failed', 'persona_half_released', 'persona_asked']) {
      await createPersonaFromRole({ id, name: id });
    }
    await finish('persona_done');
    await begin('persona_working');
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, 'persona_failed', { ...await getPersona('persona_failed'), lifecycleState: 'error' });
    await finish('persona_half_released');
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.leases, 'persona_half_released', { ...await getPersonaLease('persona_half_released'), status: 'active', releasedAt: undefined });
    await enqueuePersonaMailboxItem({
      personaId: 'persona_asked', idempotencyKey: 'later', kind: 'assignment', source: { kind: 'assignment', sourceId: 'ticket' }, summary: 'Later.',
    });

    const found: string[] = [];
    const opened = await recordsOpenedBy(async () => found.push(...(await listPersonasToReconcile()).map(({ id }) => id)));
    expect(found.sort()).toEqual(['persona_asked', 'persona_failed', 'persona_half_released', 'persona_working']);
    expect(opened).toEqual([]);
  });
});

it('opens no memory and no finished work to check the behaviors and goals of a Persona', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_done', name: 'Ada' });
    await finish('persona_done');
    expect(await recordsOpenedBy(() => reconcilePersonaRoleBehaviors())).toEqual([]);
    expect(await recordsOpenedBy(() => startPersonaGoalRuntime())).toEqual([]);
    stopPersonaGoalRuntime();
  });
});
