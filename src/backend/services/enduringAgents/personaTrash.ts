import { openPersonaWork } from '@/backend/execution/flow/openPersonaWork';
import { getSchedulerService } from '@/backend/services/scheduler';
import { moveToTrash, type TrashEntry } from '@/backend/services/trash';
import { EnduringAgentIdSchema, type Persona } from '@/shared/types/enduringAgent';
import { agentsWithMemoryOf } from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';
import { deleteCollectionItem } from '@/utils/storage/backend';

import { quiescePersonaForDeletionWithinRuntimeLock } from './activityRuntime';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { deletePersona, PersonaDeletionNotFoundError, previewPersonaDeletion } from './personaDeletion';
import { cancelPersonaFlowDispatchById } from './personaDispatcher';
import { withPersonaRuntimeLock } from './runtimeLock';
import { createPersona, getPersona, getPersonaDeletionTombstone } from './store';

const log = createLogger('backend/services/enduringAgents/personaTrash');

/** What the Persona has written stays in its chats, and each of them ends its work cleanly while it still may. Returns how many. */
async function endWork(personaId: string): Promise<number> {
  const { endStandingPersonaRun } = await import('@/backend/execution/flow/stopConversationRun');
  const work = await openPersonaWork(personaId);
  await Promise.all(work.map(async ({ dispatchId, conversationId, activityId }) => {
    await cancelPersonaFlowDispatchById({ personaId, dispatchId, reason: 'The agent was deleted.' }, { waitForCompletion: true });
    if (conversationId && activityId) await endStandingPersonaRun(conversationId, activityId);
  }));
  return new Set(work.flatMap(({ conversationId }) => conversationId ?? [])).size;
}

/**
 * Deletes a Persona so that it can come back: its work stops, its own record waits in the trash, and
 * what it owns stays where it is, out of reach without that record, until the trash entry goes for good.
 * Its automations rest until it is back.
 */
export async function movePersonaToTrash(personaId: string): Promise<TrashEntry> {
  EnduringAgentIdSchema.parse(personaId);
  const scheduler = getSchedulerService();
  const stoppedChats = await endWork(personaId).catch(error => {
    log.warn(`Not all work of the deleted agent ${personaId} could be ended cleanly:`, error);
    return 0;
  });
  const moved = await withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await getPersona(personaId);
    if (!persona) throw new PersonaDeletionNotFoundError(personaId);
    await quiescePersonaForDeletionWithinRuntimeLock(personaId, lock);
    const keptOff = persona.lifecycleState === 'disabled' || persona.lifecycleState === 'sleeping';
    const automations = (await scheduler.listConfigs()).filter((execution) => execution.enabled && agentsWithMemoryOf(execution).includes(personaId)).length;
    return moveToTrash<Persona, TrashEntry>({
      kind: 'persona',
      itemId: personaId,
      label: persona.name,
      counts: { automations, ...(stoppedChats ? { stoppedChats } : {}) },
      payload: keptOff ? persona : { ...persona, lifecycleState: 'idle' },
    }, async (entry) => {
      await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, personaId);
      return entry;
    });
  });
  await scheduler.reconcile().catch(error => log.warn(`The automations of the deleted agent ${personaId} could not be told at once that they rest:`, error));
  return moved;
}

export async function restorePersonaFromTrash(persona: Persona): Promise<void> {
  if (!await getPersona(persona.id)) await createPersona(persona);
  await getSchedulerService().reconcile();
  void import('@/backend/services/harness/worker').then(worker => worker.startHarnessWorker()).catch(() => undefined);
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
