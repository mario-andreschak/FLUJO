import type { FlujoChatMessage } from '@/shared/types/chat';
import { folderOfWork } from '@/backend/services/projects/projectStore';
import { createLogger } from '@/utils/logger';
import { getConversationStates } from './conversationStateRegistry';
import { stampWorkingFolder } from './messageClock';

const log = createLogger('backend/execution/flow/workingFolder');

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
    folder = await folderOfWork(conversationId, rootConversationId);
  } catch (error) {
    log.warn(`Could not look up the working folder of chat ${conversationId}; the next message tells it`, error);
    folder = previous.findLast(message => message.workingFolder !== undefined)?.workingFolder;
  }
  return stampWorkingFolder(messages, previous, folder);
}
