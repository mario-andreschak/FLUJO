/** A start repairs what the last one left half done, and leaves finished work closed: it can be years of records. */
import { promises as fs } from 'fs';
import {
  claimNextPersonaActivity,
  completePersonaActivity,
  enqueuePersonaMailboxItem,
  getPersona,
  getPersonaLease,
  listPersonas,
  reconcilePersonaFlowDispatches,
  reconcilePersonaRoleBehaviors,
  repairPersonasAtRest,
  repairPersonasAtWork,
  savePersonaWorkItem,
  startPersonaGoalRuntime,
  stopPersonaGoalRuntime,
} from '@/backend/services/enduringAgents';
import { listPersonaRuntimeBundle } from '@/backend/services/enduringAgents/activityRuntime';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { getMailboxIndex } from '@/backend/services/enduringAgents/indexing';
import { invalidatePersonaRecordCache } from '@/backend/services/enduringAgents/personaRecordCache';
import { dispatchesWhere } from '@/backend/services/enduringAgents/dispatchIndex';
import { readPersonaComposition } from '@/backend/services/enduringAgents/personaComposition';
import { saveCollectionItem } from '@/utils/storage/backend';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

jest.mock('@/backend/services/enduringAgents/activityRuntime', () => {
  const actual = jest.requireActual('@/backend/services/enduringAgents/activityRuntime');
  return { ...actual, listPersonaRuntimeBundle: jest.fn(actual.listPersonaRuntimeBundle) };
});
jest.mock('@/backend/services/enduringAgents/indexing', () => {
  const actual = jest.requireActual('@/backend/services/enduringAgents/indexing');
  return { ...actual, getMailboxIndex: jest.fn(actual.getMailboxIndex) };
});
/** It looks at the last work of each Persona in the background, after the start. */
jest.mock('@/backend/services/enduringAgents/behaviorMaintenance', () => ({
  ...jest.requireActual('@/backend/services/enduringAgents/behaviorMaintenance'), admitMissedBehaviorMaintenanceRuns: jest.fn(async () => undefined),
}));
const repairs = jest.mocked(listPersonaRuntimeBundle);

let workspaces = 0;
const inFreshWorkspace = (task: () => Promise<void>) => runWithWorkspace(`start-open-work-${process.pid}-${workspaces += 1}`, task);

/** As after a start: only what was saved is known. */
async function forgetWhatIsInMemory(): Promise<void> {
  await saveIndexesNow();
  forgetCachedWorkspace(getCurrentWorkspace());
}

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
  ENDURING_AGENT_COLLECTIONS.flowDispatches,
  ENDURING_AGENT_COLLECTIONS.activities, ENDURING_AGENT_COLLECTIONS.mailboxItems, ENDURING_AGENT_COLLECTIONS.memoryItems, ENDURING_AGENT_COLLECTIONS.workItems,
];

const isRecord = (file: string) => RECORDS.some((collection) => file.includes(`/db/${collection}/`));

async function filesOpenedBy(task: () => Promise<unknown>): Promise<string[]> {
  for (const persona of await listPersonas()) RECORDS.forEach((collection) => invalidatePersonaRecordCache(collection, persona.id));
  const spies = [jest.spyOn(fs, 'open'), jest.spyOn(fs, 'readFile')];
  try {
    await task();
    return spies.flatMap((spy) => spy.mock.calls.map(([file]) => String(file).replace(/\\/g, '/')));
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

/** The records of work and memories that `task` opens. */
const recordsOpenedBy = async (task: () => Promise<unknown>) => (await filesOpenedBy(task)).filter(isRecord);

/** The Personas that `task` repairs. */
async function repairedBy(task: () => Promise<void>): Promise<string[]> {
  repairs.mockClear();
  await task();
  return [...new Set(repairs.mock.calls.map(([personaId]) => personaId))].sort();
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

    const opened = await filesOpenedBy(async () => {
      expect(await repairedBy(repairPersonasAtRest)).toEqual(['persona_asked']);
    });
    expect(opened.filter((file) => isRecord(file) && file.includes('persona_done'))).toEqual([]);

    await forgetWhatIsInMemory();
    const openedAtOnce = await filesOpenedBy(async () => {
      expect(await repairedBy(repairPersonasAtWork)).toEqual(['persona_failed', 'persona_half_released', 'persona_working']);
    });
    expect(openedAtOnce.filter((file) => (isRecord(file) || file.includes('/persona-records/')) && /persona_(done|new|asked)/.test(file))).toEqual([]);
  });
});

it('takes no work for left behind that begins while it looks', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_begins', name: 'Ada' });
    jest.mocked(getMailboxIndex).mockImplementationOnce(async (id) => {
      await begin(id);
      return getMailboxIndex(id);
    });
    expect(await repairedBy(repairPersonasAtRest)).toEqual([]);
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

it('opens no memory and no finished work to show what a Persona is made of', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_done', name: 'Ada' });
    await finish('persona_done');
    expect(await recordsOpenedBy(async () => {
      expect(await readPersonaComposition('persona_done')).toMatchObject({ name: 'Ada' });
    })).toEqual([]);
  });
});

it('opens only work that is not settled before automations may run', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_done', name: 'Ada' });
    await finish('persona_done');
    const work = (id: string, more: object = {}) => saveCollectionItem(ENDURING_AGENT_COLLECTIONS.flowDispatches, id, {
      id, personaId: 'persona_done', state: 'completed', completedAt: 1, terminalProjectionsSettledAt: 1,
      admission: { kind: 'assignment', source: { kind: 'assignment', sourceId: 'ticket' } }, ...more,
    });
    for (let index = 0; index < 20; index++) await work(`settled_${index}`);
    await dispatchesWhere(() => true);
    await forgetWhatIsInMemory();
    expect(await recordsOpenedBy(() => reconcilePersonaFlowDispatches())).toEqual([]);

    await work('open', { state: 'queued', terminalProjectionsSettledAt: undefined });
    await forgetWhatIsInMemory();
    const opened = await recordsOpenedBy(() => reconcilePersonaFlowDispatches().catch(() => undefined));
    expect(new Set(opened.map((file) => file.split('/').at(-1)))).toEqual(new Set(['open.json']));
  });
});
