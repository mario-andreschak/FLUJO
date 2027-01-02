// Work that a closed or crashed FLUJO left behind goes on, and so does a chat whose AI takes work again
// (docs/architecture/goes-on-by-itself.md).
import { bringResult } from '@/backend/execution/flow/bringResult';
import { startChatDelivery } from '@/backend/execution/flow/chatDelivery';
import { listConversationSummaries, openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { holdLeftBehindChat, isInterruptedRun, savedMayGoOn } from '@/backend/execution/flow/interruptedRun';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isWaitingForPerson } from '@/backend/execution/flow/pendingInputs';
import { stopLeftLinkedRuns } from '@/backend/execution/flow/linkedAsk';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { isOwnerAlive, isAtWorkElsewhere, learnRunOwner } from '@/backend/execution/flow/runOwner';
import { activeMeetingOf } from '@/backend/execution/flow/runStateLoading';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { reconcilePersonaLease } from '@/backend/services/enduringAgents/activityRuntime';
import {
  cancelPersonaFlowDispatch, findPersonaFlowDispatchByAttribution, PersonaFlowDispatchNotFoundError,
  type PersonaFlowDispatchIdentity, type PersonaFlowDispatchRecord,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { inShortTurns, sortInShortTurns } from '@/utils/shortTurn';
import { workspaceCacheKey } from '@/utils/workspace';
import { answerPendingInput } from './answerPendingInput';
import { continueAnsweredChat, continueLeftWork, loadWaitingParents, rootOf, workOfPersona } from './continueChat';

const log = createLogger('backend/services/pendingInputs/goOnAfterRestart');

declare global {
  var __flujoChatsLookedAfter: Set<string> | undefined;
}

const lookedAfter = globalThis.__flujoChatsLookedAfter ??= new Set();

/** The work of an agent with memory, or undefined when it is over. */
async function openWork(work: PersonaFlowDispatchIdentity): Promise<PersonaFlowDispatchRecord | undefined> {
  try {
    const dispatch = await findPersonaFlowDispatchByAttribution(work);
    return dispatch.completedAt === undefined ? dispatch : undefined;
  } catch (error) {
    if (error instanceof PersonaFlowDispatchNotFoundError) return undefined;
    throw error;
  }
}

/**
 * A chat says that an agent with memory works in it, and it does not. Its work goes on through its dispatcher. Where that
 * is over or may not go on, the chat says that it stopped. A helper goes on with the chat that waits for it. When that one
 * still asks what the helper has an answer to, nobody else looks after it.
 */
async function settleWorkOfPersona(state: SharedState): Promise<void> {
  const goesOn = await savedMayGoOn(state);
  if (!state.parentRunId) {
    const work = workOfPersona(state);
    if (await openWork(work)) {
      if (!isInterruptedRun(state)) return;
      await reconcilePersonaLease(work.personaId);
    }
    if (await openWork(work)) {
      if (goesOn) return continueLeftWork(state.conversationId!);
      await cancelPersonaFlowDispatch(work, { waitForCompletion: true });
    }
  } else if (goesOn) {
    const root = rootOf(state, await loadWaitingParents(state));
    if (root === state || isInterruptedRun(root) || !root.personaAttribution) return;
    await reconcilePersonaLease(root.personaAttribution.personaId);
    return continueLeftWork(root.conversationId!);
  }
  await holdLeftBehindChat(state.conversationId!);
}

async function lookAfter(conversationId: string): Promise<void> {
  const state = await loadConversationState(conversationId);
  if (!state || hasRunHere(conversationId)) return;
  const isLeft = isInterruptedRun(state);
  const isPersona = isAnsweredByPersona(state);
  if (isLeft && (!isPersona || await isOwnerAlive(state.recovery!))) return;
  const over = (state.pendingInputs ?? []).filter((input) => input.kind === 'pause' && input.resumesAt <= Date.now());
  for (const { id } of over) await answerPendingInput(conversationId, id, { kind: 'pause' });
  if (over.length > 0) return;
  if (isPersona && (isLeft || state.status === 'running') && !await activeMeetingOf(state)) return settleWorkOfPersona(state);
  if (await activeMeetingOf(state) && isWaitingForPerson(state)) return;
  continueAnsweredChat(rootOf(state, await loadWaitingParents(state)));
  await bringResult(conversationId);
}

/** Goes on with one chat that says it works while nothing works on it here. The next look tries again when it cannot yet. */
export async function goOnWith(conversationId: string): Promise<void> {
  const key = workspaceCacheKey(conversationId);
  if (lookedAfter.has(key)) return;
  lookedAfter.add(key);
  await lookAfter(conversationId)
    .catch((error) => log.warn('A chat could not go on yet; the next look tries again', { conversationId, error }))
    .finally(() => lookedAfter.delete(key));
}

/**
 * Chats that say they work while nothing works on them here, longest waiting first. Each one goes on, asks the person or
 * says that it stopped; one that is paused goes on when its time has come, and one that has ended brings its result to the
 * agent that waits for it. Then the messages go out that no agent has taken yet. A chat that takes long holds up only this
 * look; the next one passes it by. `full`: the first look after a start, also for what FLUJO began in its last moments and
 * has not in its saved list.
 */
export async function goOnAfterRestart({ full }: { full: boolean }): Promise<void> {
  await learnRunOwner();
  if (await isEncryptionLocked()) return;
  if (full) {
    await stopLeftLinkedRuns();
    await listConversationSummaries();
  }
  const chats = await openConversationIndex();
  const left: ConversationSummary[] = [];
  await inShortTurns(chats.ids(), (id) => {
    const row = chats.get(id);
    const isDue = row?.resumesAt === undefined || row.resumesAt <= Date.now();
    if (row && isDue && (row.status === 'running' || row.owesResult || isInterruptedRun(row)) && !hasRunHere(id)) left.push(row);
  });
  for (const { id, recovery } of await sortInShortTurns(left, (a, b) => a.updatedAt - b.updatedAt)) {
    if (!await isAtWorkElsewhere(recovery)) await goOnWith(id);
  }
  await startChatDelivery();
}
