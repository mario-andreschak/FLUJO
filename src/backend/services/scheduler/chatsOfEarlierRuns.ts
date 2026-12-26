import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { chatsWithMarks } from '@/backend/execution/flow/conversationMarks';
import { emptyConversationTrash } from '@/backend/execution/flow/conversationTrash';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { listedAutomation, openListedAutomations } from './listedAutomations';

const HAS_ENDED = new Set(['completed', 'capped']);

/**
 * An automation that starts many times a day would leave thousands of chats nobody ever looks at. When a run has ended,
 * the chats of the runs before it go, except those somebody opened, pinned, put away or went on in, and those that
 * failed while this one did not. What the runs came to stays in the history of the automation.
 */
export async function letGoOfEarlierRuns({ id, saveConversations, personaId }: PlannedExecution): Promise<void> {
  if (saveConversations || personaId) return;
  const [index] = await Promise.all([openConversationIndex(), openListedAutomations()]);
  const runs = index.runsOf(id);
  if (!runs || !listedAutomation(id)?.isFrequent) return;
  const { status } = index.get(runs.newest) ?? {};
  const isOver = (run: string) => {
    const chat = index.get(run);
    return run !== runs.newest && chat !== undefined && !chat.hasPerson && !chat.waitingFor
      && (HAS_ENDED.has(chat.status ?? '') || (chat.status === 'error' && (status === 'error' || isStoppedConversation(chat))));
  };
  const over = [...runs.all].filter(isOver);
  if (!over.length) return;
  const marked = await chatsWithMarks(new Set(over));
  const { deleted } = await deleteConversations(over.filter(run => !marked.has(run)), 'never', 'helpers-too');
  if (deleted.size) await emptyConversationTrash(chat => deleted.has(chat.id));
}
