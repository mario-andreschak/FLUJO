import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  claimNextPersonaActivity, completePersonaActivity, enqueuePersonaMailboxItem,
} from '@/backend/services/enduringAgents/activityRuntime';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { deletePersona, previewPersonaDeletion } from '@/backend/services/enduringAgents/personaDeletion';
import { listPersonaFlowDispatches } from '@/backend/services/enduringAgents/personaDispatcher';
import { readPersonaHistoryDetails } from '@/backend/services/enduringAgents/personaHistoryDetails';
import { personaHistoryKey } from '@/backend/services/enduringAgents/personaPresentation';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { planPersonaRecoveryRestore } from '@/backend/services/enduringAgents/personaRecoveryPlan';
import { runPersonaRuntimeRetentionSweep } from '@/backend/services/enduringAgents/personaRuntimeRetentionRollout';
import {
  putAwayWholeRecords, readWholeRecord, WHOLE_RECORDS_FOLDER,
} from '@/backend/services/enduringAgents/wholeRecords';
import { listPersonaActivities, listPersonaMailboxItems } from '@/backend/services/enduringAgents/store';
import type { PersonaActivity, PersonaMailboxItem } from '@/shared/types/enduringAgent';
import { saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';
import { storeRetentionState } from './fixtures/retentionState';

jest.setTimeout(120_000);

const DAY = 24 * 60 * 60 * 1_000;
let sequence = 0;
const fresh = <T>(task: () => Promise<T>) => runWithWorkspace(`whole-records-${process.pid}-${++sequence}`, task);
const folder = () => path.join(getWorkspaceDataDir(), 'db', WHOLE_RECORDS_FOLDER);

async function workOnce(personaId: string, key: string): Promise<void> {
  await enqueuePersonaMailboxItem({
    personaId, idempotencyKey: key, kind: 'assignment', source: { kind: 'assignment', sourceId: key },
    summary: `What was asked in ${key}`,
  });
  const { lease, activity } = (await claimNextPersonaActivity({ personaId, ttlMs: 120_000 }))!;
  await completePersonaActivity({
    workspaceId: lease.workspaceId, personaId, activityId: activity.id, leaseId: lease.id,
    holderId: lease.holderId, fencingToken: lease.fencingToken,
    status: 'error', error: `Why ${key} went wrong`,
  });
}

async function agentWithOldWork() {
  await storeRetentionState({ mode: 'active' });
  const { persona } = await createPersonaFromRole({ id: 'old_agent', name: 'Old Agent' });
  await workOnce(persona.id, 'work-1');
  await workOnce(persona.id, 'work-2');
  return persona;
}

describe('old work of an agent with memory', () => {
  it('stays readable in full after its daily records were made short', async () => fresh(async () => {
    const persona = await agentWithOldWork();
    const [activities, items] = await Promise.all([listPersonaActivities(persona.id), listPersonaMailboxItems(persona.id)]);

    await runPersonaRuntimeRetentionSweep({ now: Date.now() + 31 * DAY });

    const shortActivities = await listPersonaActivities(persona.id);
    expect(shortActivities.map(({ error }) => error)).toEqual([undefined, undefined]);
    for (const { id, compactedAt } of shortActivities) {
      expect(await readWholeRecord<PersonaActivity>(persona.id, 'activities', id, compactedAt!))
        .toEqual(activities.find((activity) => activity.id === id));
    }
    for (const { id, summary, compactedAt } of await listPersonaMailboxItems(persona.id)) {
      expect(summary).toBeUndefined();
      expect(await readWholeRecord<PersonaMailboxItem>(persona.id, 'mailbox-items', id, compactedAt!))
        .toEqual(items.find((item) => item.id === id));
    }
  }));

  it('shows what was asked, what came of it and what the agent was told, whenever it was', async () => fresh(async () => {
    const persona = await agentWithOldWork();
    const [activity] = await listPersonaActivities(persona.id);
    const asked = `Compare every offer. ${'All the small print. '.repeat(3_000)}`;
    const dispatch = {
      schemaVersion: 1, id: 'dispatch_old', workspaceId: getCurrentWorkspace(), personaId: persona.id,
      idempotencyDigest: 'a'.repeat(64), requestHash: 'b'.repeat(64), state: 'completed',
      admission: { kind: 'assignment', priority: 'normal', source: { kind: 'assignment', sourceId: 'work-1' } },
      flowInput: { source: 'api', messages: [{ role: 'user', content: 'Earlier' }, { role: 'user', content: asked }] },
      activityId: activity.id, createdAt: activity.createdAt, updatedAt: activity.updatedAt,
      completedAt: activity.updatedAt, terminalProjectionsSettledAt: activity.updatedAt,
      outcome: { status: 'completed', outputText: 'The second one', personaId: persona.id, activityId: activity.id, behaviorRevisionId: 'revision_1' },
    };
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.flowDispatches, dispatch.id, dispatch);
    const read = () => readPersonaHistoryDetails(persona.id, personaHistoryKey(activity));
    expect(await read()).toEqual({ asked, result: 'The second one', problem: activity.error });
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.flowDispatches, 'dispatch_added', {
      ...dispatch, id: 'dispatch_added', flowInput: { source: 'api', prompt: 'And hurry.' }, routingDecision: 'steered',
      createdAt: activity.createdAt + 1, outcome: { ...dispatch.outcome, outputText: undefined },
    });
    const now = await read();
    expect(now).toEqual({ asked: `${asked}\n\nAnd hurry.`, result: 'The second one', problem: activity.error });

    await runPersonaRuntimeRetentionSweep({ now: Date.now() + 365 * DAY });
    expect((await listPersonaFlowDispatches(persona.id))[0].flowInput).toBeUndefined();
    expect(await read()).toEqual(now);

    await fs.rm(folder(), { recursive: true });
    expect(await read()).toEqual({ result: 'The second one', removed: true });
    expect(await readPersonaHistoryDetails(persona.id, 'history_unknown')).toBeNull();
  }));

  it('is not made short while its whole form cannot be put away, and is once that works', async () => fresh(async () => {
    const persona = await agentWithOldWork();
    const before = await listPersonaActivities(persona.id);
    await fs.writeFile(folder(), 'in the way');

    const blocked = await runPersonaRuntimeRetentionSweep({ now: Date.now() + 31 * DAY });

    expect(blocked).toMatchObject({ mode: 'active', modeAfter: 'active', anomalies: [], personasFailed: 0 });
    expect(await listPersonaActivities(persona.id)).toEqual(before);

    await fs.rm(folder());
    await runPersonaRuntimeRetentionSweep({ now: Date.now() + 31 * DAY });
    expect((await listPersonaActivities(persona.id)).every(({ compactedAt }) => compactedAt !== undefined)).toBe(true);
  }));

  it('goes into the recovery copy, and leaves with the agent when that is deleted for good', async () => fresh(async () => {
    const persona = await agentWithOldWork();
    await runPersonaRuntimeRetentionSweep({ now: Date.now() + 31 * DAY });

    const { bytes } = await capturePersonaRecovery();
    const restored = planPersonaRecoveryRestore(bytes, 'whole-records-copy').files
      .filter((file) => file.path.startsWith(`db/${WHOLE_RECORDS_FOLDER}/${persona.id}/`));
    expect(restored.map((file) => file.path.split('/')[3]).sort()).toEqual(['activities', 'mailbox-items']);
    expect(restored.every((file) => file.personaId === persona.id)).toBe(true);

    const { previewToken } = await previewPersonaDeletion(persona.id);
    await deletePersona(persona.id, { confirmation: 'DELETE', previewToken, archivePolicy: 'anonymize' });
    expect(await fs.readdir(folder())).toEqual([]);
  }));
});

describe('files of whole records', () => {
  const at = Date.UTC(2026, 0, 5, 12);
  const entry = (id: string, text = id) => ({ record: { id, text }, at });

  it('share one file a day, and a repeated attempt keeps one copy', async () => fresh(async () => {
    await putAwayWholeRecords('agent', 'activities', [entry('a'), entry('b', 'first try')]);
    await putAwayWholeRecords('agent', 'activities', [entry('b', 'second try'), entry('c')]);

    const day = path.join(folder(), 'agent', 'activities', '2026-01-05');
    expect(await fs.readdir(day)).toEqual(['00000001.json.gz']);
    expect(await readWholeRecord('agent', 'activities', 'a', at)).toEqual({ id: 'a', text: 'a' });
    expect(await readWholeRecord('agent', 'activities', 'b', at)).toEqual({ id: 'b', text: 'second try' });
    expect(await readWholeRecord('agent', 'activities', 'c', at)).toEqual({ id: 'c', text: 'c' });
  }));

  it('hold as much as there is, in parts, and never write over a damaged one', async () => fresh(async () => {
    const large = 'x'.repeat(1_500_000);
    await putAwayWholeRecords('agent', 'flow-dispatches', Array.from({ length: 7 }, (_, index) => entry(`r${index}`, large)));
    const day = path.join(folder(), 'agent', 'flow-dispatches', '2026-01-05');
    expect((await fs.readdir(day)).length).toBeGreaterThan(1);
    for (let index = 0; index < 7; index++) {
      expect(await readWholeRecord('agent', 'flow-dispatches', `r${index}`, at)).toMatchObject({ text: large });
    }

    const newest = path.join(day, (await fs.readdir(day)).sort().at(-1)!);
    await fs.writeFile(newest, 'damaged');
    await putAwayWholeRecords('agent', 'flow-dispatches', [entry('later')]);
    expect(await fs.readFile(newest, 'utf8')).toBe('damaged');
    expect(await readWholeRecord('agent', 'flow-dispatches', 'later', at)).toMatchObject({ id: 'later' });
  }));
});
