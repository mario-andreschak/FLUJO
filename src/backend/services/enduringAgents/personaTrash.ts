import { getSchedulerService } from '@/backend/services/scheduler';
import { putInTrash, type TrashEntry } from '@/backend/services/trash';
import { EnduringAgentIdSchema, type Persona } from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger';
import { deleteCollectionItem } from '@/utils/storage/backend';

import { quiescePersonaForDeletionWithinRuntimeLock } from './activityRuntime';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { deletePersona, PersonaDeletionNotFoundError, previewPersonaDeletion } from './personaDeletion';
import { withPersonaRuntimeLock } from './runtimeLock';
import { createPersona, getPersona, getPersonaDeletionTombstone } from './store';

const log = createLogger('backend/services/enduringAgents/personaTrash');

/**
 * Deletes a Persona so that it can come back: its work stops, its own record waits in the trash, and
 * what it owns stays where it is, out of reach without that record, until the trash entry goes for good.
 * Its automations rest until it is back.
 */
export async function movePersonaToTrash(personaId: string): Promise<TrashEntry> {
  EnduringAgentIdSchema.parse(personaId);
  const scheduler = getSchedulerService();
  const moved = await withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await getPersona(personaId);
    if (!persona) throw new PersonaDeletionNotFoundError(personaId);
    await quiescePersonaForDeletionWithinRuntimeLock(personaId, lock);
    const keptOff = persona.lifecycleState === 'disabled' || persona.lifecycleState === 'sleeping';
    const automations = (await scheduler.listConfigs()).filter(({ personaId: id, enabled }) => id === personaId && enabled).length;
    const entry = await putInTrash<Persona>({
      kind: 'persona',
      itemId: personaId,
      label: persona.name,
      counts: { automations },
      payload: keptOff ? persona : { ...persona, lifecycleState: 'idle' },
    });
    await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, personaId);
    return entry;
  });
  await scheduler.reconcile().catch(error => log.warn(`The automations of the deleted agent ${personaId} could not be told at once that they rest:`, error));
  return moved;
}

export async function restorePersonaFromTrash(persona: Persona): Promise<void> {
  if (!await getPersona(persona.id)) await createPersona(persona);
  await getSchedulerService().reconcile();
}

/** Erases a deleted Persona with everything it owns. One that is there again is left alone. */
export async function erasePersonaFromTrash(persona: Persona): Promise<void> {
  const begun = await getPersonaDeletionTombstone(persona.id);
  if (!begun && await getPersona(persona.id)) return;
  if (!begun) await createPersona({ ...persona, lifecycleState: 'disabled' });
  try {
    await deletePersona(persona.id, {
      previewToken: begun?.previewToken ?? (await previewPersonaDeletion(persona.id)).previewToken,
      archivePolicy: begun?.archivePolicy ?? 'anonymize',
      confirmation: 'DELETE',
    });
  } catch (error) {
    if (!await getPersonaDeletionTombstone(persona.id)) {
      await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, persona.id);
    }
    throw error;
  }
}
