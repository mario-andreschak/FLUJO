import {
  createPersonaCreationDraft,
  deletePersonaCreationDraft,
  getPersonaCreationDraft,
  listPersonaCreationDrafts,
  listPersonas,
  updatePersonaCreationDraft,
} from '@/backend/services/enduringAgents';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { finishPersonaCreationDraft } from '@/backend/services/enduringAgents/personaDrafts';
import { listTrash } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

let workspaceSequence = 0;

function workspaceId(label: string): string {
  workspaceSequence += 1;
  return `persona-drafts-${label}-${process.pid}-${workspaceSequence}`;
}

const payload = {
  step: 2,
  name: '',
  mission: 'Help later',
  avatarUrl: '',
  roleVersionId: '',
  coreFlowRef: '',
  behaviorFlowRefs: [],
  appRefs: [],
  appsEdited: false,
  memories: ['A fact saved before the Persona is complete.'],
  idempotencyKey: 'draft-final-create-key',
};

describe('Persona creation drafts', () => {
  it('persists incomplete data without creating runtime Persona records', async () => {
    await runWithWorkspace(workspaceId('incomplete'), async () => {
      const draft = await createPersonaCreationDraft({
        id: 'draft_incomplete',
        payload,
      });

      expect(draft).toMatchObject({
        id: 'draft_incomplete',
        status: 'draft',
        revision: 1,
        payload,
      });
      expect(await listPersonaCreationDrafts()).toEqual([draft]);
      expect(await listPersonas()).toEqual([]);
    });
  });

  it('lists the others and finishes them although one is damaged', async () => {
    await runWithWorkspace(workspaceId('damaged'), async () => {
      const draft = await createPersonaCreationDraft({ id: 'draft_whole', payload });
      await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, 'draft_damaged', { id: 'draft_damaged', payload: {} });
      expect(await listPersonaCreationDrafts()).toEqual([draft]);
      await finishPersonaCreationDraft(payload.idempotencyKey);
      expect(await listPersonaCreationDrafts()).toEqual([]);
    });
  });

  it('makes create and update retries idempotent and lets the newest save count', async () => {
    await runWithWorkspace(workspaceId('revision'), async () => {
      const created = await createPersonaCreationDraft({
        id: 'draft_revision',
        payload,
      });
      await expect(createPersonaCreationDraft({
        id: 'draft_revision',
        payload,
      })).resolves.toEqual(created);

      const nextPayload = { ...payload, name: 'Mina' };
      const updated = await updatePersonaCreationDraft(created.id, {
        expectedRevision: created.revision,
        payload: nextPayload,
      });
      expect(updated.revision).toBe(2);

      await expect(updatePersonaCreationDraft(created.id, {
        expectedRevision: created.revision,
        payload: nextPayload,
      })).resolves.toEqual(updated);
      await expect(updatePersonaCreationDraft(created.id, {
        expectedRevision: created.revision,
        payload: { ...nextPayload, mission: 'Newest text' },
      })).resolves.toMatchObject({ revision: 3, payload: { mission: 'Newest text' } });
    });
  });

  it('keeps what two windows wrote, and what had to give way as a draft of its own', async () => {
    await runWithWorkspace(workspaceId('two-windows'), async () => {
      const { id } = await createPersonaCreationDraft({ id: 'draft_two_windows', payload });
      await updatePersonaCreationDraft(id, { payload: { ...payload, name: 'Mina', step: 3 }, before: payload });
      const both = await updatePersonaCreationDraft(id, {
        payload: { ...payload, mission: 'Answer mail', memories: [...payload.memories, 'Likes tea'] }, before: payload,
      });
      expect(both.payload).toMatchObject({ name: 'Mina', mission: 'Answer mail', memories: [...payload.memories, 'Likes tea'] });
      expect(await listTrash({ kind: 'persona-draft' })).toEqual([]);

      const newest = await updatePersonaCreationDraft(id, { payload: { ...payload, mission: 'Answer calls' }, before: payload });
      expect(newest.payload).toMatchObject({ name: 'Mina', mission: 'Answer calls' });
      const [replaced] = await listTrash({ kind: 'persona-draft' });
      await restoreDeletedEntity(replaced.id);
      expect((await listPersonaCreationDrafts()).map((draft) => draft.payload.mission).sort()).toEqual(['Answer calls', 'Answer mail']);
    });
  });

  it('is gone without a trace in the trash once it is an agent', async () => {
    await runWithWorkspace(workspaceId('finished'), async () => {
      await createPersonaCreationDraft({ id: 'draft_finished', payload: { ...payload, name: 'Mina' } });
      await createPersonaCreationDraft({ id: 'draft_other', payload: { ...payload, idempotencyKey: 'another' } });
      await createPersonaFromRole({ name: 'Mina', idempotencyKey: payload.idempotencyKey });
      expect((await listPersonaCreationDrafts()).map(({ id }) => id)).toEqual(['draft_other']);
      expect(await listTrash({ kind: 'persona-draft' })).toEqual([]);
    });
  });

  it('isolates drafts by workspace and discards only the selected record', async () => {
    const firstWorkspace = workspaceId('first');
    const secondWorkspace = workspaceId('second');

    const first = await runWithWorkspace(firstWorkspace, () => (
      createPersonaCreationDraft({ id: 'draft_shared_id', payload })
    ));
    const second = await runWithWorkspace(secondWorkspace, async () => {
      expect(await getPersonaCreationDraft(first.id)).toBeNull();
      const created = await createPersonaCreationDraft({
        id: first.id,
        payload: { ...payload, name: 'Other workspace' },
      });
      expect(created.workspaceId).toBe(secondWorkspace);
      expect(await listPersonaCreationDrafts()).toEqual([created]);
      return created;
    });

    await runWithWorkspace(firstWorkspace, async () => {
      expect((await getPersonaCreationDraft(first.id))?.payload.name).toBe('');
      await deletePersonaCreationDraft(first.id);
      expect(await getPersonaCreationDraft(first.id)).toBeNull();
      expect(await listPersonaCreationDrafts()).toEqual([]);

      const [entry] = await listTrash({ kind: 'persona-draft' });
      await restoreDeletedEntity(entry.id);
      expect(await getPersonaCreationDraft(first.id)).toEqual(first);
      await deletePersonaCreationDraft(first.id);
    });
    await runWithWorkspace(secondWorkspace, async () => {
      const updated = await updatePersonaCreationDraft(second.id, {
        expectedRevision: second.revision,
        payload: { ...second.payload, mission: 'Updated only in workspace two' },
      });
      expect(updated.payload).toMatchObject({
        name: 'Other workspace',
        mission: 'Updated only in workspace two',
      });
      expect(await listPersonaCreationDrafts()).toEqual([updated]);
    });
  });

  it('rejects malformed values that are present', async () => {
    await runWithWorkspace(workspaceId('invalid'), async () => {
      await expect(createPersonaCreationDraft({
        id: 'draft_invalid',
        payload: { ...payload, avatarUrl: 'file:///private/avatar.png' },
      })).rejects.toThrow();
    });
  });
});
