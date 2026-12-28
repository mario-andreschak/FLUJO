import { AsyncResource } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { forgetWaitingResponsesOf } from '@/app/v1/responses/waitingResponses';
import { forgetPermissionsOf } from '@/backend/services/approvals/permissions';
import type { ProblemCode } from '@/shared/problemCodes';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { quickChatFlowId } from '@/utils/shared/quickChat';
import { isConversationDeleted, markConversationDeleted } from './cancellation';
import { stopStart } from './chatDelivery';
import { isConversationExecutionLocked } from './conversationExecutionLock';
import { loadConversationFileMetadata } from './conversationFiles';
import { openConversationIndex, openWholeConversationIndex, watchConversationIndex, type ConversationIndexView } from './conversationIndex';
import { helpersBelow, withVersions } from './conversationList';
import { getConversationStates } from './conversationStateRegistry';
import { putConversationsInTrash, undoFailedDeletion } from './conversationTrash';
import { clearFlowCache } from './flowEngineRegistry';
import { keepForUndo } from './interruptedRun';
import { openPersonaWork, type OpenPersonaWork } from './openPersonaWork';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import { isUnderWay, stopConversationRun, STOPPING_HOLDS_ANSWER_MS } from './stopConversationRun';
import { holdWorkflowsOfDeletedChat } from './ultracode/workflowEngine';
import { listUltrateams } from '@/backend/services/ultrateam/teamStore';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/deleteConversations');

const host = globalThis as typeof globalThis & { __flujoChatDeletions?: Map<string, Promise<unknown>> };
const deletions = host.__flujoChatDeletions ??= new Map();

type PersonaChats = 'with-owner-rules' | 'never';
type Reach = 'only-these' | 'helpers-too' | 'versions-and-helpers';

export interface ConversationDeletion {
  /** The chats that are gone. */
  deleted: Set<string>;
  /** Why a chat that was asked for is still there. */
  kept: Map<string, { reason: string; code?: ProblemCode; error?: unknown }>;
}

/**
 * Puts aside what agents with memory do or still have to do in these chats, so nothing writes them again. That can also
 * be a chat where somebody else answers by now.
 */
async function endPersonaWork(chats: ReadonlySet<string>): Promise<void> {
  const { putPersonaFlowDispatchAside } = await import('@/backend/services/enduringAgents');
  const work = await openPersonaWork().catch((error): OpenPersonaWork[] => {
    log.warn('Could not read what agents with memory still have to do in chats that are deleted.', error);
    return [];
  });
  await Promise.all(work.filter(({ conversationId }) => conversationId && chats.has(conversationId)).map(dispatch => (
    putPersonaFlowDispatchAside(dispatch)
      .catch(error => log.warn(`Could not end the work of an agent with memory in chat ${dispatch.conversationId} before it is deleted.`, error))
  )));
}

async function endTeamWork(chats: ReadonlySet<string>): Promise<void> {
  const teamChats = new Set((await listUltrateams(({ open, conversationId }) => open && chats.has(conversationId)))
    .map(({ conversationId }) => conversationId));
  if (teamChats.size === 0) return;
  const { holdTeamsOfDeletedChat } = await import('@/backend/services/ultrateam');
  await Promise.all([...teamChats].map(id => holdTeamsOfDeletedChat(id)
    .catch(error => log.warn(`Could not pause a team of deleted chat ${id}; the team sweep tries again.`, error))));
}

async function endWorkflowWork(chats: ReadonlySet<string>): Promise<void> {
  await Promise.all([...chats].map(id => holdWorkflowsOfDeletedChat(id)
    .catch(error => log.warn(`Could not stop a workflow of deleted chat ${id}.`, error))));
}
async function keepWhatWorks(ids: readonly string[]): Promise<Map<string, SharedState>> {
  const atWork = new Map<string, SharedState>();
  for (const id of ids) {
    const live = getConversationStates().get(id);
    if (live && isUnderWay(live) && !live.isCancelled && !live.executionAuthority?.signal?.aborted) atWork.set(id, live);
  }
  await Promise.all([...atWork].map(([id, live]) => keepForUndo(id, live)
    .catch(error => log.warn(`Chat ${id} could not be saved as it stood when it was deleted.`, error))));
  ids.forEach(markConversationDeleted);
  return atWork;
}

async function stopWork(ids: readonly string[], atWork: ReadonlyMap<string, SharedState>): Promise<void> {
  await Promise.all(ids.map(async (id) => {
    void stopStart(id);
    const live = atWork.get(id);
    if (live && !live.personaAttribution) {
      await stopConversationRun(id, live, `delete-${id}`, 'deletion')
        .catch(error => log.warn(`Could not stop the work in chat ${id} cleanly before it is deleted.`, error));
    }
    const state = live ?? getConversationStates().get(id);
    if (state) state.isCancelled = true;
    if (!isConversationExecutionLocked(id)) getConversationStates().delete(id);
    clearFlowCache(quickChatFlowId(id));
  }));
}

/** Waits until the deletions of these chats that have begun are over, so that "Undo" finds the chats in the trash and their work put aside. */
export async function deletionsOver(ids: readonly string[]): Promise<void> {
  await Promise.allSettled(ids.map(id => deletions.get(workspaceCacheKey(id))));
}

/** A helper or a version of these chats that is read for the list only now goes after them, unless they are back by then. */
function deleteWhatIsReadLater(
  chats: ConversationIndexView, asked: readonly string[], all: ReadonlySet<string>, personaChats: PersonaChats, reach: Reach, deletedAt: number,
): void {
  const later = new Set(chats.notReadYet);
  const byFirst = new Map(reach === 'versions-and-helpers' ? [...all].map(id => [chats.get(id)?.versionOf?.first ?? id, id]) : []);
  const stop = watchConversationIndex(AsyncResource.bind(async (id: string) => {
    if (!later.delete(id)) return;
    const { parentConversationId: parent, versionOf, personaOwned } = chats.get(id) ?? {};
    const goesWith = parent && all.has(parent) ? parent : byFirst.get(versionOf?.first ?? id);
    if (goesWith === undefined || personaOwned) return;
    await deletionsOver(asked);
    if (!isConversationDeleted(goesWith)) return;
    await deleteConversations([id], personaChats, 'helpers-too', deletedAt)
      .catch(error => log.warn(`Chat ${id} stays, although the chat it belongs to was deleted.`, error));
  }));
  void openWholeConversationIndex().finally(stop);
}

/**
 * Deletes chats, with their helpers and their other versions as far as `reach` says: at once for whoever looks, however
 * many they are. Then all of them are stopped, and the files of each move to the trash as soon as its run has let go of
 * it. A helper that stays stands on its own afterwards, as one of a Persona always does. Work that does not stop is waited
 * for only briefly; `deletionsOver` waits for all of it.
 */
export async function deleteConversations(...order: Parameters<typeof deleteNow>): Promise<ConversationDeletion> {
  const keys = order[0].map(id => workspaceCacheKey(id));
  const begun = deleteNow(...order);
  const over = begun.then(({ stopped }) => stopped);
  for (const key of keys) deletions.set(key, over);
  void over.catch(error => log.warn('The work in deleted chats did not end cleanly.', error)).then(() => {
    for (const key of keys) if (deletions.get(key) === over) deletions.delete(key);
  });
  const { deletion } = await begun;
  await Promise.race([over, sleep(STOPPING_HOLDS_ANSWER_MS, undefined, { ref: false })]);
  return deletion;
}

async function deleteNow(
  ids: string[],
  personaChats: PersonaChats,
  reach: Reach,
  deletedAt = Date.now(),
): Promise<{ deletion: ConversationDeletion; stopped?: Promise<unknown> }> {
  const result: ConversationDeletion = { deleted: new Set(), kept: new Map() };
  const chats = await openConversationIndex(ids[0]);
  const asked = new Set(reach === 'versions-and-helpers' ? withVersions(chats, ids) : ids);
  const stateOf = async (id: string) => getConversationStates().get(id)
    ?? (chats.get(id) ? undefined : await loadConversationFileMetadata<SharedState>(id));
  const all = new Set([...asked, ...reach === 'only-these' ? [] : helpersBelow(chats, asked)]);
  if (reach !== 'only-these' && chats.isReading) deleteWhatIsReadLater(chats, ids, all, personaChats, reach, deletedAt);
  const family: string[] = [];
  for (const id of all) {
    let state: Awaited<ReturnType<typeof stateOf>>;
    try {
      state = await stateOf(id);
    } catch (error) {
      log.error(`Could not read chat ${id} to delete it.`, error);
      result.kept.set(id, { reason: 'The chat could not be read.', error });
      continue;
    }
    const isOfPersona = Boolean(chats.get(id)?.personaOwned) || isPersonaOwnedConversationState(state);
    if (isOfPersona && !asked.has(id)) continue;
    if (isOfPersona && personaChats === 'never') {
      result.kept.set(id, { reason: 'This chat belongs to an agent with memory. Delete it on the computer FLUJO runs on.', code: 'THIS_COMPUTER_ONLY' });
    } else if (state || chats.get(id)) family.push(id);
    else {
      markConversationDeleted(id);
      result.deleted.add(id);
    }
  }
  if (!family.length) return { deletion: result };

  const atWork = await keepWhatWorks(family);
  const atRest = Promise.withResolvers<void>();
  try {
    await putConversationsInTrash(family, deletedAt, atRest.promise);
    family.forEach(id => result.deleted.add(id));
  } catch (error) {
    log.error('Could not delete chats.', error);
    for (const id of family) {
      result.kept.set(id, { reason: 'The chat could not be deleted.', error });
      await undoFailedDeletion(id).catch(problem => log.warn(`Chat ${id} could not go on after it was not deleted.`, problem));
    }
    return { deletion: result };
  }
  const gone = new Set(family);
  const stopped = Promise.all([
    stopWork(family, atWork),
    endPersonaWork(gone),
    endTeamWork(gone),
    endWorkflowWork(gone),
    forgetWaitingResponsesOf(gone),
    forgetPermissionsOf(gone).catch(error => log.warn('What was allowed for deleted chats could not be taken back.', error)),
  ]).finally(atRest.resolve);
  return { deletion: result, stopped };
}
