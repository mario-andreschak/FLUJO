import { putInTrash } from '@/backend/services/trash';
import {
  CreatePersonaCreationDraftInputSchema,
  PERSONA_CREATION_DRAFT_SCHEMA_VERSION,
  PersonaCreationDraftSchema,
  UpdatePersonaCreationDraftInputSchema,
  type PersonaCreationDraft,
  type PersonaCreationDraftPayload,
} from '@/shared/types/enduringAgent';
import type { TrashEntry } from '@/shared/types/trash';
import { getCurrentWorkspace } from '@/utils/workspace';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItemEntriesStrict,
  loadCollectionItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';

import { canonicalJson } from './behaviorRevisions';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { randomEnduringAgentId } from './ids';

function draftMutation<T>(draftId: string, task: () => Promise<T>): Promise<T> {
  assertSafeCollectionId(draftId);
  return runInWriteChain(
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.personaCreationDrafts}/${draftId}`,
    task,
  );
}

function parseDraft(value: unknown): PersonaCreationDraft {
  return PersonaCreationDraftSchema.parse(value);
}

function assertCurrentWorkspace(draft: PersonaCreationDraft): PersonaCreationDraft {
  const workspaceId = getCurrentWorkspace();
  if (draft.workspaceId !== workspaceId) {
    throw new Error(
      `Persona draft ${JSON.stringify(draft.id)} belongs to workspace `
      + `${JSON.stringify(draft.workspaceId)}, not ${JSON.stringify(workspaceId)}.`,
    );
  }
  return draft;
}

function samePayload(
  left: PersonaCreationDraftPayload,
  right: PersonaCreationDraftPayload,
): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

async function readDraftRecord(draftId: string): Promise<PersonaCreationDraft | null> {
  assertSafeCollectionId(draftId);
  const value = await loadCollectionItem<unknown | null>(
    ENDURING_AGENT_COLLECTIONS.personaCreationDrafts,
    draftId,
    null,
  );
  if (value === null) return null;
  const draft = assertCurrentWorkspace(parseDraft(value));
  if (draft.id !== draftId) {
    throw new Error(
      `Persona draft storage id ${JSON.stringify(draftId)} does not match record id `
      + `${JSON.stringify(draft.id)}.`,
    );
  }
  return draft;
}

export function getPersonaCreationDraft(
  draftId: string,
): Promise<PersonaCreationDraft | null> {
  return readDraftRecord(draftId);
}

export async function listPersonaCreationDrafts(): Promise<PersonaCreationDraft[]> {
  const entries = await listCollectionItemEntriesStrict<unknown>(
    ENDURING_AGENT_COLLECTIONS.personaCreationDrafts,
  );
  return entries.map(({ id, item }) => {
    const draft = assertCurrentWorkspace(parseDraft(item));
    if (draft.id !== id) {
      throw new Error(
        `Persona draft storage id ${JSON.stringify(id)} does not match record id `
        + `${JSON.stringify(draft.id)}.`,
      );
    }
    return draft;
  }).sort((left, right) => (
    right.updatedAt - left.updatedAt || left.id.localeCompare(right.id)
  ));
}

/** The newest word counts, also for a draft another window has thrown away meanwhile. */
function saveDraft(draftId: string, payload: PersonaCreationDraftPayload): Promise<PersonaCreationDraft> {
  const workspaceId = getCurrentWorkspace();
  return draftMutation(draftId, async () => {
    const existing = await readDraftRecord(draftId);
    if (existing && samePayload(existing.payload, payload)) return existing;
    const now = Date.now();
    const draft = PersonaCreationDraftSchema.parse({
      schemaVersion: PERSONA_CREATION_DRAFT_SCHEMA_VERSION,
      id: draftId,
      workspaceId,
      status: 'draft',
      payload,
      revision: (existing?.revision ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: existing ? Math.max(now, existing.updatedAt + 1) : now,
    });
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, draft.id, draft);
    return draft;
  });
}

export async function createPersonaCreationDraft(value: unknown): Promise<PersonaCreationDraft> {
  const { id, payload } = CreatePersonaCreationDraftInputSchema.parse(value);
  return saveDraft(id ?? randomEnduringAgentId('draft'), payload);
}

export async function updatePersonaCreationDraft(draftId: string, value: unknown): Promise<PersonaCreationDraft> {
  return saveDraft(draftId, UpdatePersonaCreationDraftInputSchema.parse(value).payload);
}

/** Answers the entry in the trash that brings it back, or nothing when it was gone already. */
export function deletePersonaCreationDraft(draftId: string): Promise<TrashEntry | undefined> {
  return draftMutation(draftId, async () => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return undefined;
    const entry = await putInTrash<PersonaCreationDraft>({ kind: 'persona-draft', itemId: draftId, label: draft.payload.name, payload: draft });
    await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, draftId);
    return entry;
  });
}

export async function restorePersonaCreationDraft(deleted: PersonaCreationDraft): Promise<void> {
  await draftMutation(deleted.id, async () => {
    if (await readDraftRecord(deleted.id)) return;
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, deleted.id, deleted);
  });
}
