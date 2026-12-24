import type { FlujoChatMessage } from '@/shared/types/chat';
import { readChatFolder } from '@/backend/services/projects/projectStore';
import { createLogger } from '@/utils/logger';
import { hasCallerTools } from './callerToolOffers';
import { getConversationStates } from './conversationStateRegistry';
import { stampWorkingFolder } from './messageClock';

const log = createLogger('backend/execution/flow/workingFolder');

/**
 * The folder a model hears of. An app that brings its own tools works in a folder of its
 * own, so it hears of FLUJO's only when the chat was put in one.
 */
export async function folderToTell(conversationId: string, rootConversationId?: string): Promise<string | undefined> {
  const chat = await readChatFolder(conversationId, rootConversationId);
  return chat.stored || !hasCallerTools(conversationId) ? chat.folder : undefined;
}

/**
 * Tells the model the folder the chat works in now, with the message sent now. A folder that
 * cannot be looked up is told with the next message.
 */
export async function tellWorkingFolder(
  messages: FlujoChatMessage[],
  conversationId: string,
  { previous = getConversationStates().get(conversationId)?.messages ?? [], rootConversationId }: { previous?: readonly FlujoChatMessage[]; rootConversationId?: string } = {},
): Promise<FlujoChatMessage[]> {
  let folder: string | undefined;
  try {
    folder = await folderToTell(conversationId, rootConversationId);
  } catch (error) {
    log.warn(`Could not look up the working folder of chat ${conversationId}; the next message tells it`, error);
    folder = previous.findLast(message => message.workingFolder !== undefined)?.workingFolder;
  }
  return stampWorkingFolder(messages, previous, folder);
}
