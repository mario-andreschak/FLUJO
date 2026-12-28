import { promises as fs } from 'node:fs';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { listPersonaSummaries } from '@/backend/services/enduringAgents/personaSummary';
import { createPersona, listPersonas } from '@/backend/services/enduringAgents/store';
import { createPersonaWorkItem, updatePersonaWorkItem } from '@/backend/services/enduringAgents/workItems';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { deleteCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

let sequence = 0;

async function withMixedCasePersonas(task: (ids: string[]) => Promise<void>) {
  await runWithWorkspace(`summary-pagination-${process.pid}-${++sequence}`, async () => {
    const { persona } = await createPersonaFromRole({ name: 'Pagination template' });
    for (const id of ['persona_a_lower', 'persona_B_upper', 'persona_z_lower', 'persona_Y_upper', 'persona_-x', 'persona__x']) {
      await createPersona({ ...persona, id, name: id, factoryKeyHash: undefined });
    }
    await task((await listPersonas()).map(item => item.id));
  });
}

it('visits every mixed-case Persona exactly once and reaches the end', async () => {
  await withMixedCasePersonas(async expected => {
    const visited: string[] = [];
    let cursor: string | null = null;
    let hasMore = true;
    for (let page = 0; page < expected.length && hasMore; page++) {
      const result = await listPersonaSummaries({ pageSize: 1, cursor });
      visited.push(...result.items.map(item => item.id));
      cursor = result.nextCursor;
      hasMore = result.hasMore;
    }
    expect(visited).toEqual(expected);
    expect(hasMore).toBe(false);
    expect(cursor).toBeNull();
  });
});

it('lists a Persona whose template is lost beside all the others', async () => {
  await withMixedCasePersonas(async expected => {
    const persona = (await listPersonas())[0];
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, persona.id, { ...persona, roleVersionId: 'rolever_lost' });
    const { items } = await listPersonaSummaries({ pageSize: 100 });
    expect(items.map(({ id }) => id)).toEqual(expected);
    expect(items.filter(({ role }) => !role).map(({ name }) => name)).toEqual([persona.name]);
  });
});

it('continues past a removed boundary record using the same ordering as the store', async () => {
  await withMixedCasePersonas(async expected => {
    const boundaryIndex = expected.indexOf('persona_B_upper');
    const first = await listPersonaSummaries({ pageSize: boundaryIndex + 1 });
    expect(first.items.at(-1)?.id).toBe('persona_B_upper');
    await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, 'persona_B_upper');
    const remaining = await listPersonaSummaries({ pageSize: 100, cursor: first.nextCursor });
    expect(remaining.items.map(item => item.id)).toEqual(expected.slice(boundaryIndex + 1));
    expect(remaining.hasMore).toBe(false);
    expect(remaining.nextCursor).toBeNull();
  });
});

it('opens the same files again however much finished work a Persona has', async () => {
  await runWithWorkspace(`summary-cost-${process.pid}`, async () => {
    const { persona } = await createPersonaFromRole({ name: 'Busy for years' });
    const work = async (count: number) => {
      for (let index = 0; index < count; index++) {
        const item = await createPersonaWorkItem({ personaId: persona.id, title: `Job ${index}` });
        await updatePersonaWorkItem(persona.id, item.id, { status: 'cancelled' });
        await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: `${count}-${index}`, kind: 'maintenance',
          source: { kind: 'maintenance' }, payloadRef: `payload-${count}-${index}`, summary: 'Look after memories' } as never);
      }
    };
    const filesOpened = async () => {
      await saveIndexesNow();
      await listPersonaSummaries({ pageSize: 10 });
      const readFile = jest.spyOn(fs, 'readFile');
      const open = jest.spyOn(fs, 'open');
      try {
        const page = await listPersonaSummaries({ pageSize: 10 });
        expect(page.items).toHaveLength(1);
        return { count: readFile.mock.calls.length + open.mock.calls.length, summary: page.items[0] };
      } finally {
        readFile.mockRestore();
        open.mockRestore();
      }
    };
    await work(1);
    const before = await filesOpened();
    await work(9);
    const after = await filesOpened();
    expect(after.count).toBe(before.count);
    expect(after.summary.queuedCount).toBe(10);
  });
});

it('says what a Persona works on from the mailbox item it claimed', async () => {
  await runWithWorkspace(`summary-current-${process.pid}`, async () => {
    const { persona } = await createPersonaFromRole({ name: 'At work' });
    for (const summary of ['Answer Mario', 'Tidy the desk']) {
      await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: summary, kind: 'assignment',
        source: { kind: 'assignment' }, payloadRef: `payload-${summary.length}`, summary } as never);
    }
    const claim = await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 60_000 });
    const [summary] = (await listPersonaSummaries()).items;
    expect(summary).toMatchObject({
      status: 'working', queuedCount: 1,
      currentWork: { activityId: claim!.activity.id, status: 'running', summary: claim!.mailboxItem.summary },
    });
  });
});
