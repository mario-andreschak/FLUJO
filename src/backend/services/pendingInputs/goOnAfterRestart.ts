// Work that a closed or crashed FLUJO left behind goes on, and so does a chat whose AI takes work again
// (docs/architecture/goes-on-by-itself.md).
import { bringResult } from '@/backend/execution/flow/bringResult';
import { startChatDelivery } from '@/backend/execution/flow/chatDelivery';
import { listConversationSummaries, openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { isInterruptedRun } from '@/backend/execution/flow/interruptedRun';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { learnRunOwner } from '@/backend/execution/flow/runOwner';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { answerPendingInput, goOn, loadWaitingParents, rootOf } from './answerPendingInput';

const log = createLogger('backend/services/pendingInputs/goOnAfterRestart');

async function goOnWith(conversationId: string): Promise<void> {
  const state = await loadConversationState(conversationId);
  if (!state || hasRunHere(conversationId)) return;
  if (isInterruptedRun(state) && !isAnsweredByPersona(state)) return;
  for (const input of state.pendingInputs ?? []) {
    if (input.kind === 'pause' && input.resumesAt <= Date.now()) await answerPendingInput(conversationId, input.id, { kind: 'pause' });
  }
  await goOn(rootOf(state, await loadWaitingParents(state)));
  await bringResult(conversationId);
}

/**
 * Chats that say they work while nothing works on them here, longest waiting first. Each one goes on, asks the person or
 * says that it stopped; one that is paused goes on when its time has come, and one that has ended brings its result to the
 * agent that waits for it. Then the messages go out that no agent has taken yet. `full`: also what FLUJO began in its last moments and has not in its saved list.
 */
export async function goOnAfterRestart({ full }: { full: boolean }): Promise<void> {
  if (await isEncryptionLocked()) return;
  await learnRunOwner();
  if (full) await listConversationSummaries();
  const chats = await openConversationIndex();
  const left = [...chats.ids()].flatMap((id) => {
    const row = chats.get(id);
    const isDue = row?.resumesAt === undefined || row.resumesAt <= Date.now();
    return row && isDue && (row.status === 'running' || row.owesResult || isInterruptedRun(row)) && !hasRunHere(id) ? [row] : [];
  }).sort((a, b) => a.updatedAt - b.updatedAt);
  for (const { id } of left) {
    await goOnWith(id).catch((error) => log.warn('A chat could not go on after the start yet; the next look tries again', { conversationId: id, error }));
  }
  await startChatDelivery();
}
