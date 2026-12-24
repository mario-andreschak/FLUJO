import type { FlujoChatMessage } from '@/shared/types/chat';
import { readChatFolder } from '@/backend/services/projects/projectStore';
import { createLogger } from '@/utils/logger';
import { hasCallerTools } from './callerToolOffers';
import { stampWorkingFolder } from './messageClock';

const log = createLogger('backend/execution/flow/workingFolder');

/**
 * Tells the model the folder the chat works in now, with the message sent now. An app that
 * brings its own tools works in a folder of its own, so it hears of FLUJO's only when the
 * chat was put in one. A folder that cannot be looked up is told with the next message.
 */
export async function tellWorkingFolder(
  messages: FlujoChatMessage[],
  conversationId: string,
  { previous = messages, rootConversationId }: { previous?: readonly FlujoChatMessage[]; rootConversationId?: string } = {},
): Promise<FlujoChatMessage[]> {
  let folder: string | undefined;
  try {
    const chat = await readChatFolder(conversationId, rootConversationId);
    if (chat.stored || !hasCallerTools(conversationId)) folder = chat.folder;
  } catch (error) {
    log.warn(`Could not look up the working folder of chat ${conversationId}; the next message tells it`, error);
    folder = previous.findLast(message => message.workingFolder !== undefined)?.workingFolder;
  }
  return stampWorkingFolder(messages, previous, folder);
}
