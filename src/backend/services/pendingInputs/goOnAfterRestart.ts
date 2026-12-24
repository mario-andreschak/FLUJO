// Work that a closed or crashed FLUJO left behind goes on (docs/architecture/goes-on-by-itself.md).
import { startChatDelivery } from '@/backend/execution/flow/chatDelivery';
import { listConversationSummaries, openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { isInterruptedRun } from '@/backend/execution/flow/interruptedRun';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { learnRunOwner } from '@/backend/execution/flow/runOwner';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { goOn, loadWaitingParents, rootOf } from './answerPendingInput';

const log = createLogger('backend/services/pendingInputs/goOnAfterRestart');

async function goOnWith(conversationId: string): Promise<void> {
  const state = await loadConversationState(conversationId);
  if (!state || hasRunHere(conversationId)) return;
  await goOn(rootOf(state, await loadWaitingParents(state)));
}

/**
 * Chats that say they work while nothing works on them here, longest waiting first. Each one goes on, asks the person or
 * says that it stopped. Then the messages go out that no agent has taken yet. `full`: also what FLUJO began in its last
 * moments and has not in its saved list.
 */
export async function goOnAfterRestart({ full }: { full: boolean }): Promise<void> {
  if (await isEncryptionLocked()) return;
  await learnRunOwner();
  if (full) await listConversationSummaries();
  const chats = await openConversationIndex();
  const left = [...chats.ids()].flatMap((id) => {
    const row = chats.get(id);
    return row && (row.status === 'running' || isInterruptedRun(row)) && !hasRunHere(id) ? [row] : [];
  }).sort((a, b) => a.updatedAt - b.updatedAt);
  for (const { id } of left) {
    await goOnWith(id).catch((error) => log.warn('A chat could not go on after the start yet; the next look tries again', { conversationId: id, error }));
  }
  await startChatDelivery();
}
