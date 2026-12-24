import {
  claimNextPersonaActivity,
  createPersonaWorkItem,
  enqueuePersonaMailboxItem,
  getPersonaDeletionTombstone,
  movePersonaToTrash,
  storeMemoryCandidate,
} from '@/backend/services/enduringAgents';
import { getPersona, listMemoryItems, listPersonaWorkItems } from '@/backend/services/enduringAgents/store';
import { listTrash, TRASH_RETENTION_MS } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { runWithWorkspace } from '@/utils/workspace';

import { createPersonaFromRole } from './fixtures/personaFactory';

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

  it('erases everything it owns once the trash lets go of it', () => withWorkingPersona(async (personaId) => {
    await movePersonaToTrash(personaId);

    expect(await listTrash({ kind: 'persona', now: Date.now() + TRASH_RETENTION_MS + 1 })).toEqual([]);
    expect(await getPersonaDeletionTombstone(personaId)).toMatchObject({ status: 'completed' });
    expect(await listMemoryItems(personaId)).toEqual([]);
    expect(await listTrash({ kind: 'persona' })).toEqual([]);
  }));
});
