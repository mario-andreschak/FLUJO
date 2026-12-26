import { randomUUID } from 'node:crypto';
import { copyFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { withoutWayBack } from '@/shared/utils/changedFilesInTalk';
import { DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { isConversationDeleted } from './cancellation';
import { setupForCopy } from './chatSetup/setupOfChat';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { restoreConversationFile } from './conversationFiles';
import { appendAsOne, deleteConversationLog } from './conversationLog';
import { bringToRest } from './interruptedRun';
import { loadConversationStateReadOnly } from './loadConversationState';
import { persistConversationState } from './persistConversationState';
import { eventsOfShownMessages, isInModelContext, shownMessages } from './shownMessages';
import type { SharedState } from './types';

/** So many messages go into the log at a time. Other chats go on in between. */
const MESSAGES_AT_ONCE = 1000;

async function logShownMessages(state: SharedState, shown: readonly FlujoChatMessage[]): Promise<void> {
  for (let at = 0; at < shown.length; at += MESSAGES_AT_ONCE) {
    await appendAsOne(state, eventsOfShownMessages(shown.slice(at, at + MESSAGES_AT_ONCE).map(withoutWayBack)));
  }
}

const isChat = (value: Record<string, unknown>): value is Record<string, unknown> & SharedState =>
  typeof value.conversationId === 'string' && Array.isArray(value.messages);

/** Saves a chat from a backup, at rest. `shown` is all it shows, when that is more than its AI is given. */
export async function restoreConversation(conversationId: string, chat: Record<string, unknown>, shown: readonly FlujoChatMessage[] = []): Promise<void> {
  if (isChat(chat)) {
    await logShownMessages(chat, shown);
    await bringToRest(chat);
  }
  await restoreConversationFile(conversationId, chat);
}

interface Copy {
  /** The id the copy gets. Asked for it again, the answer is the copy that is there. */
  id?: string;
  title?: string;
}

/** Copies `part` of what a chat shows into a new chat. The copy exists once its last file is written. */
export async function copyConversation(
  source: Readonly<SharedState>, part: readonly FlujoChatMessage[], { id = randomUUID(), title }: Copy = {},
): Promise<string> {
  return withConversationExecutionLock(id, async () => {
    if (!isConversationDeleted(id) && !await loadConversationStateReadOnly(id)) await writeCopy(source, part, id, title);
    return id;
  });
}

async function writeCopy(
  source: Readonly<SharedState>, part: readonly FlujoChatMessage[], conversationId: string, title?: string,
): Promise<void> {
  await deleteConversationLog(conversationId);
  const now = Date.now();
  const copy: SharedState = {
    conversationId,
    title: title ?? source.title ?? DEFAULT_CONVERSATION_TITLE,
    ...setupForCopy(source, conversationId),
    trackingInfo: { executionId: `exec-${conversationId}-${now}`, startTime: now, nodeExecutionTracker: [] },
    messages: [],
    status: 'completed',
    source: 'chat',
    currentNodeId: part.findLast(message => message.processNodeId)?.processNodeId,
    lastUserMessageAt: part.findLast(message => message.role === 'user')?.timestamp,
    createdAt: now,
    updatedAt: now,
  };
  const rules = source.messages.filter(message => message.role === 'system');
  try {
    await logShownMessages(copy, part.map(message => message.notForAll ? { ...message, outOfContext: true } : message));
    copy.messages = [...rules, ...shownMessages(copy).filter(isInModelContext)];
    await copyFolderOfChat(source.conversationId!, conversationId, source.nextSetup?.folder);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, copy);
  } catch (error) {
    await deleteConversationLog(conversationId);
    throw error;
  }
}
