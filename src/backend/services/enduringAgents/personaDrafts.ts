import { appNamesAsNow } from '@/backend/services/mcp/appNames';
import { putInTrash, type TrashEntry } from '@/backend/services/trash';
import {
  CreatePersonaCreationDraftInputSchema,
  PERSONA_CREATION_DRAFT_SCHEMA_VERSION,
  PersonaCreationDraftPayloadSchema,
  PersonaCreationDraftSchema,
  UpdatePersonaCreationDraftInputSchema,
  type PersonaCreationDraft,
  type PersonaCreationDraftPayload,
} from '@/shared/types/enduringAgent';
import { isSame, mergeChanges } from '@/shared/utils/mergeChanges';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItemsWithStats,
  loadCollectionItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';

import { canonicalJson } from './behaviorRevisions';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { randomEnduringAgentId } from './ids';

const log = createLogger('backend/services/enduringAgents/personaDrafts');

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

async function draftIn(value: unknown, draftId: string): Promise<PersonaCreationDraft> {
  const draft = assertCurrentWorkspace(parseDraft(value));
  if (draft.id !== draftId) {
    throw new Error(
      `Persona draft storage id ${JSON.stringify(draftId)} does not match record id `
      + `${JSON.stringify(draft.id)}.`,
    );
  }
  return withAppsAsNow(draft);
}

async function readDraftRecord(draftId: string): Promise<PersonaCreationDraft | null> {
  assertSafeCollectionId(draftId);
  const value = await loadCollectionItem<unknown | null>(
    ENDURING_AGENT_COLLECTIONS.personaCreationDrafts,
    draftId,
    null,
  );
  return value === null ? null : draftIn(value, draftId);
}

async function withAppsAsNow(draft: PersonaCreationDraft): Promise<PersonaCreationDraft> {
  return { ...draft, payload: { ...draft.payload, appRefs: await appNamesAsNow(draft.payload.appRefs, draft.updatedAt) } };
}

export function getPersonaCreationDraft(
  draftId: string,
): Promise<PersonaCreationDraft | null> {
  return readDraftRecord(draftId);
}

export async function listPersonaCreationDrafts(): Promise<PersonaCreationDraft[]> {
  const stored = await listCollectionItemsWithStats<unknown>(
    ENDURING_AGENT_COLLECTIONS.personaCreationDrafts,
  );
  const drafts = await Promise.all(stored.map(({ id, item }) => draftIn(item, id).catch((error) => {
    log.warn(`Unfinished Persona ${id} is damaged and left out of the list`, error);
    return [];
  })));
  return drafts.flat().sort((left, right) => (
    right.updatedAt - left.updatedAt || left.id.localeCompare(right.id)
  ));
}

const moveToTrash = (draft: PersonaCreationDraft): Promise<TrashEntry> => putInTrash<PersonaCreationDraft>({
  kind: 'persona-draft', itemId: draft.id, label: draft.payload.name, payload: draft,
});

/** Two windows went on with one draft: both keep what they wrote. Text that has to give way waits in the trash as a draft of its own. */
async function mergeDraft(
  before: PersonaCreationDraftPayload,
  mine: PersonaCreationDraftPayload,
  existing: PersonaCreationDraft,
): Promise<PersonaCreationDraftPayload> {
  const theirs = { ...existing.payload, step: mine.step };
  const { success, data } = PersonaCreationDraftPayloadSchema.safeParse(mergeChanges({ ...before, step: mine.step }, mine, theirs));
  const merged = success ? data : mine;
  if (!isSame(merged, mergeChanges({ ...before, step: mine.step }, theirs, mine))) {
    await moveToTrash({ ...existing, id: randomEnduringAgentId('draft') });
  }
  return merged;
}

/** The newest word counts, also for a draft another window has thrown away meanwhile. */
function saveDraft(
  draftId: string,
  written: PersonaCreationDraftPayload,
  before?: PersonaCreationDraftPayload,
): Promise<PersonaCreationDraft> {
  const workspaceId = getCurrentWorkspace();
  return draftMutation(draftId, async () => {
    const existing = await readDraftRecord(draftId);
    const payload = existing && before ? await mergeDraft(before, written, existing) : written;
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
  const { payload, before } = UpdatePersonaCreationDraftInputSchema.parse(value);
  return saveDraft(draftId, payload, before);
}

export function deletePersonaCreationDraft(draftId: string): Promise<TrashEntry | undefined> {
  return draftMutation(draftId, async () => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return undefined;
    const entry = await moveToTrash(draft);
    await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, draftId);
    return entry;
  });
}

/** The draft is an agent now, so nothing of it stays unfinished and nothing was deleted. */
export async function finishPersonaCreationDraft(idempotencyKey: string): Promise<void> {
  const finished = (await listPersonaCreationDrafts()).filter(({ payload }) => payload.idempotencyKey === idempotencyKey);
  await Promise.all(finished.map(({ id }) => draftMutation(id, () => (
    deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, id)
  ))));
}

export async function restorePersonaCreationDraft(deleted: PersonaCreationDraft): Promise<void> {
  await draftMutation(deleted.id, async () => {
    if (await readDraftRecord(deleted.id)) return;
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personaCreationDrafts, deleted.id, deleted);
  });
}
